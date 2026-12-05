"""Function-aware, bounded chunks with semantic + identifier-aware ranking."""
from functools import lru_cache
import base64
import os
from pathlib import Path
import re
import numpy as np
from . import storage
from .analysis import source_fingerprint
from .archive import language_of

INDEX_VERSION = 4  # 4: chunks carry a language and cover non-Python source
MAX_CHARS = 900
MAX_LINES = 24
OVERLAP_LINES = 3
MAX_CHUNKS = 40_000

@lru_cache(maxsize=1)
def encoder():
    os.environ.setdefault('HF_HOME', str(Path(__file__).resolve().parents[2] / 'data/model-cache'))
    from sentence_transformers import SentenceTransformer
    return SentenceTransformer(os.getenv('EMBEDDING_MODEL', 'sentence-transformers/all-MiniLM-L6-v2'))


def chunks(project):
    result = []
    by_file = {}
    for symbol in project.get('symbols', []):
        if symbol['kind'] == 'function': by_file.setdefault(symbol['file'], []).append(symbol)
    sources = {**project.get('other_files', {}), **project['files']}
    for path, source in sorted(sources.items()):
        language = language_of(path) or 'Text'
        lines = source.splitlines()
        cursor, spans = 0, []
        for symbol in sorted(by_file.get(path, []), key=lambda s: (s['line'], -s['end_line'])):
            start, end = symbol['line']-1, symbol['end_line']
            if start < cursor: continue  # nested definitions remain in their enclosing function's chunks
            if start > cursor: spans.append((cursor, start, '', ''))
            spans.append((start, end, symbol['qualified_name'], lines[start][:180]))
            cursor = end
        if cursor < len(lines): spans.append((cursor, len(lines), '', ''))
        for start, end, name, header in spans:
            at = start
            while at < end:
                stop, count = at, 0
                if len(lines[at]) > MAX_CHARS:
                    # Keep accurate line references even for generated single-line source.
                    for column in range(0, len(lines[at]), MAX_CHARS):
                        result.append({'file': path, 'line': at+1, 'end_line': at+1, 'column': column, 'language': language,
                                       'source': lines[at][column:column+MAX_CHARS], 'symbol': name, 'header': header})
                    at += 1
                    continue
                while stop < end and stop-at < MAX_LINES and count+len(lines[stop])+1 <= MAX_CHARS:
                    count += len(lines[stop])+1; stop += 1
                stop = max(stop, at+1)
                text = '\n'.join(lines[at:stop])
                if text.strip():
                    result.append({'file': path, 'line': at+1, 'end_line': stop, 'language': language, 'source': text, 'symbol': name, 'header': header})
                at = max(at+1, stop-OVERLAP_LINES) if stop < end else stop
            if len(result) > MAX_CHUNKS:
                raise ValueError('Project produces too many retrieval chunks. Upload a smaller source subset.')
    return result


def embedding_text(chunk):
    context = f"{chunk['file']} {chunk.get('symbol', '')} {chunk.get('header', '')}".strip()
    return context + '\n' + chunk['source']


def fit_chunks(pieces, model):
    """Split oversized passages against the actual model tokenizer, preserving source locations."""
    tokenizer = getattr(model, 'tokenizer', None)
    maximum = getattr(model, 'max_seq_length', None)
    if tokenizer is None or not maximum: return pieces
    output = []
    for piece in pieces:
        prefix = embedding_text({**piece, 'source': ''})
        if len(tokenizer.encode(prefix, add_special_tokens=True)) >= maximum - 8:
            raise ValueError('Embedding model context is too small for source metadata. Choose a model with a larger context.')
        source, at = piece['source'], 0
        while at < len(source):
            remaining = source[at:]
            if len(tokenizer.encode(prefix + remaining, add_special_tokens=True)) <= maximum:
                end = len(source)
            else:
                low, high = at + 1, len(source)
                while low < high:
                    middle = (low + high + 1)//2
                    if len(tokenizer.encode(prefix + source[at:middle], add_special_tokens=True)) <= maximum: low = middle
                    else: high = middle - 1
                end = low
            fragment = source[at:end]
            line = piece['line'] + source[:at].count('\n')
            output.append({**piece, 'line': line,
                           'end_line': line + fragment.rstrip('\n').count('\n'),
                           'column': (piece.get('column', 0) + at) if '\n' not in source[:at] else len(source[:at].rsplit('\n', 1)[-1]),
                           'source': fragment})
            at = end
            if len(output) > MAX_CHUNKS: raise ValueError('Project produces too many token-sized retrieval chunks. Upload a smaller source subset.')
    return output


def tokens(text):
    # Snake/camel case identifier pieces plus full identifiers are useful code-search signals.
    expanded = re.sub(r'([a-z])([A-Z])', r'\1 \2', text).lower()
    words = set(re.findall(r'[a-z][a-z0-9_]*', expanded))
    return words | {part for word in words for part in word.split('_') if len(part) > 1}


def rank_chunks(pieces, similarities, query, k):
    query_tokens = tokens(query)
    ranked = []
    for i, piece in enumerate(pieces):
        text_tokens = tokens(embedding_text(piece))
        overlap = len(query_tokens & text_tokens)/max(1, len(query_tokens))
        symbol = piece.get('symbol', '').lower()
        exact = bool(symbol and (re.search(r'(?<![a-z0-9_])' + re.escape(symbol) + r'(?![a-z0-9_])', query.lower()) is not None or symbol.split('.')[-1] in query_tokens))
        score = float(similarities[i]) + .18*overlap + (.28 if exact else 0)
        ranked.append((score, i))
    remaining = sorted(ranked, key=lambda item: (-item[0], item[1]))
    chosen, counts = [], {}
    while remaining and len(chosen) < k:
        # A soft diversity penalty, not a hard quota that would discard relevant same-file chunks.
        best = max(range(len(remaining)), key=lambda j: remaining[j][0] - .06*counts.get(pieces[remaining[j][1]]['file'], 0))
        score, i = remaining.pop(best)
        piece = pieces[i]
        chosen.append({**piece, 'score': round(float(similarities[i]), 4), 'retrieval_score': round(score, 4)})
        counts[piece['file']] = counts.get(piece['file'], 0)+1
    return chosen


# Keep one decoded index in memory. The persisted index remains the cold-start cache.
_cached_index = None


def index_fingerprint(project):
    python = project.get('source_fingerprint') or source_fingerprint(project['files'])
    other = project.get('other_files')
    return python if not other else source_fingerprint({'python': python, 'other': source_fingerprint(other)})


def get_index(project_id, project, model_name):
    global _cached_index
    digest = index_fingerprint(project)
    key = (storage.DB, project_id, model_name, INDEX_VERSION, project.get('analysis_version'), digest)
    cached = _cached_index
    if cached is not None and cached[0] == key:
        return cached[1], cached[2]

    index = storage.get('index', project_id)
    if (not index or index.get('model') != model_name or index.get('version') != INDEX_VERSION
            or index.get('analysis_version') != project.get('analysis_version') or index.get('fingerprint') != digest):
        model = encoder()
        pieces = fit_chunks(chunks(project), model)
        if not pieces: raise ValueError('Project contains no nonempty source to retrieve.')
        vectors = np.asarray(model.encode([embedding_text(c) for c in pieces], normalize_embeddings=True, batch_size=64), dtype=np.float32)
        index = {'model': model_name, 'version': INDEX_VERSION, 'fingerprint': digest, 'analysis_version': project.get('analysis_version'), 'chunks': pieces,
                 'shape': list(vectors.shape), 'vectors_b64': base64.b64encode(vectors.tobytes()).decode('ascii')}
        storage.save('index', project_id, index)
    vectors = np.frombuffer(base64.b64decode(index['vectors_b64']), dtype=np.float32).reshape(index['shape'])
    pieces = index['chunks']
    _cached_index = (key, pieces, vectors)
    return pieces, vectors


def clear_project_index(project_id):
    global _cached_index
    cached = _cached_index
    if cached is not None and cached[0][:2] == (storage.DB, project_id):
        _cached_index = None


def retrieve(project_id, project, query, k=5):
    if k <= 0:
        return []
    model_name = os.getenv('EMBEDDING_MODEL', 'sentence-transformers/all-MiniLM-L6-v2')
    pieces, vectors = get_index(project_id, project, model_name)
    vector = encoder().encode([query], normalize_embeddings=True)[0]
    return rank_chunks(pieces, vectors @ vector, query, min(k, len(pieces)))
