"""Bounded, in-memory Python source ingestion; uploaded code is never executed."""
import ast
import io
import stat
import zipfile
import zlib
from pathlib import PurePosixPath
from .config import UploadLimits, IngestionLimitError
from .file_graph import resolve_file_imports

IGNORED = {'.git', '.venv', 'venv', 'node_modules', '__pycache__', 'site-packages', 'build', 'dist', '__MACOSX'}

def read_archive(content: bytes, limits: UploadLimits | None = None, archive_name: str | None = None) -> dict[str, str]:
    limits = limits or UploadLimits.from_env()
    if len(content) > limits.max_zip_bytes:
        raise IngestionLimitError(f'ZIP exceeds the {limits.max_zip_bytes:,}-byte upload limit.')
    try: archive = zipfile.ZipFile(io.BytesIO(content))
    except zipfile.BadZipFile as exc: raise ValueError('Upload a valid ZIP archive.') from exc
    files, total, visible_paths = {}, 0, set()
    with archive:
        entries = archive.infolist()
        if len(entries) > limits.max_archive_entries:
            raise IngestionLimitError(f'Archive contains too many entries (maximum {limits.max_archive_entries:,}).')
        for entry in entries:
            path = PurePosixPath(entry.filename)
            if path.is_absolute() or '..' in path.parts or chr(92) in entry.filename or (path.parts and ':' in path.parts[0]):
                raise ValueError('Archive contains an unsafe path.')
            if stat.S_ISLNK(entry.external_attr >> 16):
                raise ValueError('Archive contains a symbolic link; upload regular source files only.')
            if entry.is_dir() or any(p in IGNORED or p.startswith('.') for p in path.parts):
                continue
            visible_paths.add(str(path))
            if path.suffix != '.py': continue
            key = str(path)
            if key in files: raise ValueError(f'Duplicate source path in archive: {key}.')
            if entry.file_size > limits.max_file_bytes:
                raise IngestionLimitError(f'{path} exceeds the {limits.max_file_bytes:,}-byte source-file limit.')
            if len(files) >= limits.max_python_files:
                raise IngestionLimitError(f'Archive exceeds the {limits.max_python_files:,}-Python-file limit.')
            if total + entry.file_size > limits.max_source_bytes:
                raise IngestionLimitError(f'Archive exceeds the {limits.max_source_bytes:,}-byte Python-source limit.')
            try:
                # Never trust only the ZIP directory's expanded-size metadata.
                with archive.open(entry) as source:
                    raw = source.read(min(limits.max_file_bytes, limits.max_source_bytes - total) + 1)
                if len(raw) > limits.max_file_bytes or total + len(raw) > limits.max_source_bytes:
                    raise IngestionLimitError('Expanded Python source exceeds configured limits.')
                files[key] = raw.decode('utf-8-sig')
                total += len(raw)
            except (UnicodeDecodeError, RuntimeError, zipfile.BadZipFile, EOFError, NotImplementedError, zlib.error) as exc:
                raise ValueError(f'Cannot read {path}; use regular, unencrypted UTF-8 source.') from exc
    if not files: raise ValueError('No Python source files found in this ZIP.')
    # Remove at most one identifiable ZIP wrapper; keep actual repository directories.
    roots = {p.split('/', 1)[0] for p in visible_paths}
    if len(roots) == 1 and all('/' in p for p in visible_paths):
        wrapper = next(iter(roots))
        zip_stem = PurePosixPath(archive_name).stem if archive_name else None
        markers = {'readme.md', 'pyproject.toml', 'setup.py', 'setup.cfg', 'requirements.txt', 'license'}
        root_markers = {p.split('/', 1)[1].lower() for p in visible_paths}
        if wrapper + '/__init__.py' not in files:
            stripped = {p.split('/', 1)[1]: source for p, source in files.items()}
            if archive_name is None or zip_stem == wrapper or markers & root_markers:
                return stripped

            trees = {}
            for path, source in files.items():
                try:
                    trees[path] = ast.parse(source)
                except (SyntaxError, ValueError, RecursionError):
                    continue
            stripped_trees = {p.split('/', 1)[1]: tree for p, tree in trees.items()}
            kept_imports, _ = resolve_file_imports(files, trees)
            stripped_imports, _ = resolve_file_imports(stripped, stripped_trees)
            if len(stripped_imports) > len(kept_imports):
                return stripped
    return files
