"""Mask credentials in uploaded source before it is stored, indexed, embedded or sent to Gemini.

Only the secret value is replaced, so line numbers stay the same and Python that was valid stays valid:
a quoted secret keeps its quotes, and a private key block keeps one line per original line.
Detection is pattern based. It catches common key formats and obvious assignments, not every secret."""
import re

REDACTION_VERSION = 1
MASK = '[REDACTED]'

_PEM = re.compile(r'(-----BEGIN [A-Z0-9 ]*PRIVATE KEY-----)(.*?)(-----END [A-Z0-9 ]*PRIVATE KEY-----)', re.S)

# Well-known token formats, matched anywhere in a file.
_TOKENS = [re.compile(pattern) for pattern in (
    r'AIza[0-9A-Za-z_\-]{35}',                                   # Google API key
    r'\b(?:AKIA|ASIA)[0-9A-Z]{16}\b',                            # AWS access key ID
    r'\bgh[pousr]_[A-Za-z0-9]{36,}\b',                           # GitHub token
    r'\bgithub_pat_[A-Za-z0-9_]{22,}\b',                         # GitHub fine-grained token
    r'\bglpat-[A-Za-z0-9_\-]{20,}\b',                            # GitLab token
    r'\bsk-ant-[A-Za-z0-9_\-]{20,}',                             # AI provider key, sk-ant- prefix
    r'\bsk-(?:proj-)?[A-Za-z0-9_\-]{20,}',                       # AI provider key, sk- prefix
    r'\bxox[abprs]-[A-Za-z0-9\-]{10,}',                          # Slack token
    r'https://hooks\.slack\.com/services/[A-Za-z0-9/]+',         # Slack webhook
    r'\b[sr]k_(?:live|test)_[A-Za-z0-9]{16,}\b',                 # Stripe key
    r'\beyJ[A-Za-z0-9_\-]{10,}\.eyJ[A-Za-z0-9_\-]{10,}\.[A-Za-z0-9_\-]{10,}',  # JSON Web Token
)]

# user:password@ inside a connection URL; the user name and host are kept.
_URL_PASSWORD = re.compile(r'(\b[a-z][a-z0-9+.\-]*://[^\s:/@"\']+:)([^\s@/"\']{3,})(@)', re.I)

_NAME = (r'[A-Za-z0-9_.\-]*(?:api[_\-]?key|apikey|secret|token|passwd|password|pwd|private[_\-]?key'
         r'|access[_\-]?key|credential|auth[_\-]?key)[A-Za-z0-9_.\-]*')
# name = "value", name: 'value', "name": "value", apiKey => "value", in any language. Only the value is masked.
_QUOTED = re.compile(r'(?i)(\b' + _NAME + r'["\']?\s*(?::=|=>|:|=)\s*[rbuf]{0,2})(["\'])([^"\'\s]{8,})(\2)')
# name: value or NAME=value on its own line, for config files only (YAML, TOML, shell, .properties).
_BARE = re.compile(r'(?im)^(\s*(?:export\s+)?' + _NAME + r'\s*[:=]\s*)([A-Za-z0-9_\-+/=!@$%^&*~]{8,})[ \t]*$')
_PLACEHOLDER = re.compile(r'(?i)^(?:x{3,}|\*+|<[^>]*>|\$\{?[A-Za-z_][A-Za-z0-9_]*\}?|\{\{.*\}\}'
                          r'|(?:your|my|example|sample|dummy|fake|placeholder|changeme|change[_\-]?this|replace)[A-Za-z0-9_\-]*'
                          r'|\[REDACTED\])$')


def redact_text(text: str, config_file: bool = False) -> tuple[str, int]:
    """Return the text with secrets masked, and how many were masked."""
    count = 0

    def pem(match):
        nonlocal count
        count += 1
        return match.group(1) + re.sub(r'[^\n]+', MASK, match.group(2)) + match.group(3)

    def whole(_match):
        nonlocal count
        count += 1
        return MASK

    def url(match):
        nonlocal count
        count += 1
        return match.group(1) + MASK + match.group(3)

    def quoted(match):
        nonlocal count
        if _PLACEHOLDER.match(match.group(3)): return match.group(0)
        count += 1
        return match.group(1) + match.group(2) + MASK + match.group(4)

    def bare(match):
        nonlocal count
        if _PLACEHOLDER.match(match.group(2)): return match.group(0)
        count += 1
        return match.group(1) + MASK

    text = _PEM.sub(pem, text)
    for pattern in _TOKENS:
        text = pattern.sub(whole, text)
    text = _URL_PASSWORD.sub(url, text)
    text = _QUOTED.sub(quoted, text)
    if config_file:
        text = _BARE.sub(bare, text)
    return text, count


def is_config_file(path: str) -> bool:
    lower = path.lower()
    return lower.endswith(('.yaml', '.yml', '.toml', '.ini', '.cfg', '.conf', '.properties', '.sh', '.bash', '.env'))


def redact_files(files: dict[str, str]) -> tuple[dict[str, str], int, list[str]]:
    """Mask every file. Returns (files, number of secrets masked, paths that had any)."""
    result, total, touched = {}, 0, []
    for path, source in files.items():
        cleaned, count = redact_text(source, is_config_file(path))
        result[path] = cleaned
        if count:
            total += count
            touched.append(path)
    return result, total, sorted(touched)


def redact_value(value):
    """Mask secrets in every string inside a JSON-like value. Returns (value, number masked)."""
    if isinstance(value, str):
        return redact_text(value)
    if isinstance(value, list):
        items = [redact_value(v) for v in value]
        return [v for v, _ in items], sum(c for _, c in items)
    if isinstance(value, dict):
        items = {k: redact_value(v) for k, v in value.items()}
        return {k: v for k, (v, _) in items.items()}, sum(c for _, c in items.values())
    return value, 0
