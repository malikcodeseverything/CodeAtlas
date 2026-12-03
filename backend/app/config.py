"""Validated limits, loaded from the environment when used (after .env loading)."""
from dataclasses import dataclass, asdict
import os

class IngestionLimitError(ValueError):
    pass

class UploadConfigurationError(ValueError):
    pass

@dataclass(frozen=True)
class UploadLimits:
    max_zip_bytes: int = 50_000_000
    max_source_bytes: int = 20_000_000
    max_file_bytes: int = 1_000_000
    max_python_files: int = 1_000
    max_archive_entries: int = 20_000
    max_symbols: int = 10_000

    @classmethod
    def from_env(cls):
        values = {}
        for name, default in asdict(cls()).items():
            key = 'CODEATLAS_' + name.upper()
            try: value = int(os.getenv(key, str(default)))
            except ValueError: raise UploadConfigurationError(f'{key} must be a positive integer.') from None
            if value <= 0: raise UploadConfigurationError(f'{key} must be a positive integer.')
            values[name] = value
        if values['max_file_bytes'] > values['max_source_bytes']:
            raise UploadConfigurationError('CODEATLAS_MAX_FILE_BYTES cannot exceed CODEATLAS_MAX_SOURCE_BYTES.')
        return cls(**values)

    def public(self):
        return asdict(self)
