export interface PageTextEvidence {
  fragments: Array<{ id: string; text: string; kind: 'text' | 'linebreak' }>;
  truncated: boolean;
}
