"""Bounded, in-memory source ingestion; uploaded code is never executed.

Python files feed static analysis. Source files in other languages are kept as text for
retrieval and question answering only, since no parser for them runs here."""
import ast
import io
import stat
import zipfile
import zlib
from pathlib import PurePosixPath
from .config import UploadLimits, IngestionLimitError
from .file_graph import resolve_file_imports

IGNORED = {'.git', '.venv', 'venv', 'node_modules', '__pycache__', 'site-packages', 'build', 'dist', '__MACOSX',
           'vendor', 'target', 'out', 'coverage', '.next', 'bower_components'}

# Extensions read as text for retrieval. Python is listed separately because it is also analyzed.
LANGUAGES = {
    '.js': 'JavaScript', '.jsx': 'JavaScript', '.mjs': 'JavaScript', '.cjs': 'JavaScript',
    '.ts': 'TypeScript', '.tsx': 'TypeScript', '.java': 'Java', '.kt': 'Kotlin', '.kts': 'Kotlin',
    '.go': 'Go', '.rs': 'Rust', '.rb': 'Ruby', '.php': 'PHP', '.cs': 'C#', '.swift': 'Swift',
    '.scala': 'Scala', '.c': 'C', '.h': 'C', '.cc': 'C++', '.cpp': 'C++', '.cxx': 'C++', '.hpp': 'C++',
    '.m': 'Objective-C', '.dart': 'Dart', '.lua': 'Lua', '.r': 'R', '.sql': 'SQL', '.sh': 'Shell',
    '.bash': 'Shell', '.vue': 'Vue', '.svelte': 'Svelte', '.html': 'HTML', '.css': 'CSS', '.scss': 'SCSS',
    '.md': 'Markdown', '.rst': 'reStructuredText', '.toml': 'TOML', '.yaml': 'YAML', '.yml': 'YAML',
}
GENERATED = ('.min.js', '.min.css', '.bundle.js', '.map', '.lock')


def language_of(path: str) -> str | None:
    lower = path.lower()
    if lower.endswith('.py'): return 'Python'
    if lower.endswith(GENERATED): return None
    if PurePosixPath(lower).name == 'dockerfile': return 'Dockerfile'
    return LANGUAGES.get(PurePosixPath(lower).suffix)

def read_archive(content: bytes, limits: UploadLimits | None = None, archive_name: str | None = None) -> dict[str, str]:
    """Python files only, for callers that analyze source. Raises when the archive has no Python."""
    python, _ = read_sources(content, limits, archive_name)
    if not python: raise ValueError('No Python source files found in this ZIP.')
    return python


def read_sources(content: bytes, limits: UploadLimits | None = None, archive_name: str | None = None) -> tuple[dict[str, str], dict[str, str]]:
    """Return (Python files, other source files). Both share the byte limits; only Python counts toward the file limit."""
    limits = limits or UploadLimits.from_env()
    if len(content) > limits.max_zip_bytes:
        raise IngestionLimitError(f'ZIP exceeds the {limits.max_zip_bytes:,}-byte upload limit.')
    try: archive = zipfile.ZipFile(io.BytesIO(content))
    except zipfile.BadZipFile as exc: raise ValueError('Upload a valid ZIP archive.') from exc
    files, other, total, visible_paths = {}, {}, 0, set()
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
            language = language_of(str(path))
            if language is None: continue
            key = str(path)
            if key in files or key in other: raise ValueError(f'Duplicate source path in archive: {key}.')
            if language != 'Python':
                # Other languages are best effort: oversized, unreadable or over-budget files are skipped, not fatal.
                if entry.file_size > limits.max_file_bytes or total + entry.file_size > limits.max_source_bytes: continue
                try:
                    with archive.open(entry) as source:
                        raw = source.read(limits.max_file_bytes + 1)
                    if len(raw) > limits.max_file_bytes or total + len(raw) > limits.max_source_bytes: continue
                    other[key] = raw.decode('utf-8-sig')
                    total += len(raw)
                except (UnicodeDecodeError, RuntimeError, zipfile.BadZipFile, EOFError, NotImplementedError, zlib.error):
                    continue
                continue
            if entry.file_size > limits.max_file_bytes:
                raise IngestionLimitError(f'{path} exceeds the {limits.max_file_bytes:,}-byte source-file limit.')
            if len(files) >= limits.max_python_files:
                raise IngestionLimitError(f'Archive exceeds the {limits.max_python_files:,}-Python-file limit.')
            if total + entry.file_size > limits.max_source_bytes:
                raise IngestionLimitError(f'Archive exceeds the {limits.max_source_bytes:,}-byte source limit.')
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
    if not files and not other: raise ValueError('No supported source files found in this ZIP.')
    if strip_wrapper(files, other, visible_paths, archive_name):
        return {p.split('/', 1)[1]: v for p, v in files.items()}, {p.split('/', 1)[1]: v for p, v in other.items()}
    return files, other


def strip_wrapper(files, other, visible_paths, archive_name) -> bool:
    """Whether to remove one identifiable ZIP wrapper folder. Actual repository directories are kept."""
    roots = {p.split('/', 1)[0] for p in visible_paths}
    if not (len(roots) == 1 and all('/' in p for p in visible_paths)): return False
    wrapper = next(iter(roots))
    if wrapper + '/__init__.py' in files: return False
    zip_stem = PurePosixPath(archive_name).stem if archive_name else None
    markers = {'readme.md', 'pyproject.toml', 'setup.py', 'setup.cfg', 'requirements.txt', 'license', 'package.json', 'go.mod', 'cargo.toml', 'pom.xml'}
    root_markers = {p.split('/', 1)[1].lower() for p in visible_paths}
    if archive_name is None or zip_stem == wrapper or markers & root_markers:
        return True
    if not files:
        return False  # without Python imports to compare, keep the folder rather than guess
    trees = {}
    for path, source in files.items():
        try:
            trees[path] = ast.parse(source)
        except (SyntaxError, ValueError, RecursionError):
            continue
    stripped = {p.split('/', 1)[1]: source for p, source in files.items()}
    stripped_trees = {p.split('/', 1)[1]: tree for p, tree in trees.items()}
    kept_imports, _ = resolve_file_imports(files, trees)
    stripped_imports, _ = resolve_file_imports(stripped, stripped_trees)
    return len(stripped_imports) > len(kept_imports)
