from functools import lru_cache
import os
from pathlib import Path
import numpy as np
from . import storage

@lru_cache(maxsize=1)
def encoder():
    os.environ.setdefault('HF_HOME', str(Path(__file__).resolve().parents[2] / 'data/model-cache'))
    from sentence_transformers import SentenceTransformer
    return SentenceTransformer(os.getenv('EMBEDDING_MODEL', 'sentence-transformers/all-MiniLM-L6-v2'))

def chunks(project):
    result = []
    for path, source in project['files'].items():
        lines = source.splitlines()
        for start in range(0, len(lines), 35):
            result.append({'file': path, 'line': start+1, 'end_line': min(start+50,len(lines)),
                           'source': '\n'.join(lines[start:start+50])})
    return result

def retrieve(project_id, project, query, k=5):
    model_name = os.getenv('EMBEDDING_MODEL', 'sentence-transformers/all-MiniLM-L6-v2')
    index = storage.get('index', project_id)
    if not index or index['model'] != model_name:
        pieces = chunks(project)
        vectors = encoder().encode([f"{c['file']}\n{c['source']}" for c in pieces], normalize_embeddings=True)
        index = {'model': model_name, 'chunks': pieces, 'vectors': vectors.tolist()}
        storage.save('index', project_id, index)
    vector = encoder().encode([query], normalize_embeddings=True)[0]
    scores = np.asarray(index['vectors']) @ vector
    return [{**index['chunks'][int(i)], 'score': round(float(scores[i]), 4)}
            for i in np.argsort(scores)[::-1][:k]]
