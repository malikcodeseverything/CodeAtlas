export type SymbolInfo = {id: string; name: string; qualified_name: string; file: string; line: number; end_line: number; kind: string; source: string};
export type CallEdge = {source: string; target: string; line: number};
export type UnresolvedCall = {source: string; expression: string; line: number};
export type Project = {
  id: string; name: string; symbols: SymbolInfo[]; edges: CallEdge[]; files: Record<string, string>;
  warnings: string[]; unresolved: UnresolvedCall[]; limitations: string;
};
export type ProjectSummary = {id: string; name: string; files: number; symbols: number};
export type Profile = {experience: string; detail: string; goal: string; risk: string};
export type Evidence = {file: string; line: number; end_line?: number; source: string; score: number};
export type ToolCall = {name: string; arguments: unknown; result: string};
export type Turn = {
  request: string; answer: string; selected?: string | null; evidence: Evidence[]; tools: ToolCall[];
  system_prompt: string; user_prompt: string; model: string;
};
export type Session = {id: string; project_id?: string; turns: Turn[]};
export type Depth = 'direct' | 'transitive';
export type Relations = {
  callers: Map<string, number>; callees: Map<string, number>;
  tests: SymbolInfo[]; affected: SymbolInfo[]; direct: SymbolInfo[]; files: Set<string>;
};
export const isTest = (s: SymbolInfo) => /(^|\/)(test_[^/]+|[^/]+_test)\.py$/.test(s.file) || s.name.startsWith('test_');
