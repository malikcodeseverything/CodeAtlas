export type SymbolInfo = {id: string; name: string; qualified_name: string; file: string; line: number; end_line: number; kind: string; source: string};
export type CallEdge = {source: string; target: string; line: number};
export type UnresolvedCall = {source: string; expression: string; line: number; reason?: string};
export type UploadLimits = {max_zip_bytes: number; max_source_bytes: number; max_file_bytes: number; max_python_files: number; max_archive_entries: number; max_symbols: number};
export type Project = {
  id: string; name: string; symbols: SymbolInfo[]; edges: CallEdge[]; files: Record<string, string>;
  warnings: string[]; unresolved: UnresolvedCall[]; limitations: string;
  /** source in languages other than Python: searchable text, no symbols or dependencies */
  other_files?: Record<string, string>;
  /** file count per language, largest first */
  languages?: Record<string, number>;
};
export type ProjectSummary = {id: string; name: string; files: number; symbols: number};
export type Profile = {experience: string; detail: string; goal: string; risk: string};
export type Evidence = {file: string; line: number; end_line?: number; source: string; score: number; language?: string};
export type ToolCall = {name: string; arguments: unknown; result: string};
export type MapView = {kind: 'folder' | 'file'; path: string};
export type Turn = {
  request: string; answer: string; selected?: string | null; viewing?: MapView | null; evidence: Evidence[]; tools: ToolCall[];
  system_prompt: string; user_prompt: string; model: string;
};
export type Session = {id: string; project_id?: string; turns: Turn[]};
export type Depth = 'direct' | 'transitive';
export type Relations = {
  callers: Map<string, number>; callees: Map<string, number>;
  tests: SymbolInfo[]; affected: SymbolInfo[]; direct: SymbolInfo[]; files: Set<string>;
};
export const isTest = (s: SymbolInfo) => /(^|\/)(test_[^/]+|[^/]+_test)\.py$/.test(s.file) || s.name.startsWith('test_');

export type Page<T> = {items: T[]; total: number; next_offset: number | null};
export type FileRelation = 'all' | 'imports' | 'calls';
export type FileEdgeKind = 'import' | 'call';
export type DependencyDirection = 'incoming' | 'outgoing';
export type MapLevel = 'directories' | 'files';
type MapNodeBase = {id: string; path: string; label: string; file_count: number; symbol_count: number};
export type FileMapNode = MapNodeBase & {
  kind: 'file'; expandable: false; internal_call_count: number;
  unresolved_call_count: number; unresolved_import_count: number; parse_warnings: string[];
};
export type DirectoryMapNode = MapNodeBase & {kind: 'directory'; expandable: true};
type ImportSite = {
  source_file: string; line: number; column: number; scope: 'module' | 'function' | 'class';
  conditional: boolean; statement: string; statement_truncated: boolean; module: string;
};
export type UnresolvedImport = ImportSite & {
  reason: 'ambiguous_module' | 'invalid_relative_import' | 'external_or_unresolved_module';
};
type ImportEvidence = ImportSite & {target_file: string};
type CallEvidence = {
  source_file: string; target_file: string; line: number;
  source_symbol: string; target_symbol: string; resolution: string;
};
type FileEdgeBase = {id: string; source: string; target: string; count: number; evidence_truncated: boolean};
export type FileMapEdge = FileEdgeBase & (
  {kind: 'import'; evidence: ImportEvidence[]} | {kind: 'call'; evidence: CallEvidence[]}
);
export type ProjectMap = {
  directory: string; level: MapLevel; relation: FileRelation; project_file_count: number;
  scope_file_count: number; nodes: Page<FileMapNode | DirectoryMapNode>; edges: Page<FileMapEdge>;
  file_links_outside_page: number; collapsed_internal_file_links: number;
  limitations: string; path_note: string | null;
};
export type FileDetails = {
  file: FileMapNode; symbols: Page<Omit<SymbolInfo, 'source'>>;
  incoming_count: number; outgoing_count: number; unresolved_imports: Page<UnresolvedImport>;
  limitations: string;
};
export type FileDependencies = {
  file: string; direction: DependencyDirection; relation: FileRelation;
  edges: Page<FileMapEdge>; limitations: string;
};
export type FileImpact = {
  file: FileMapNode; relation: FileRelation; depth: Depth; direct_count: number;
  affected: Page<{path: string; distance: number; via_file: string; kinds: FileEdgeKind[]}>;
  limitations: string;
};
