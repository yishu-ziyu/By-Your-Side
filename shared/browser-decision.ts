export interface BrowserControl {
  ref: string;
  role: string;
  name: string;
  value?: string;
  disabled: boolean;
  checked?: boolean | 'mixed';
  selected?: boolean;
  expanded?: boolean;
  focused?: boolean;
  url?: string;
  readOnly?: boolean;
  protected?: boolean;
  invalid?: boolean | string;
  scopeId?: string;
  scopeLabel?: string;
  options?: Array<{
    ref: string;
    label: string;
    disabled: boolean;
  }>;
}

export interface BrowserObservation {
  id: string;
  tabId: number;
  url: string;
  controls: BrowserControl[];
  voiceGrid: { row: number; column: number; target: string };
}

export interface BrowserActionGuard {
  observationId: string;
  operation: 'click';
  target: string;
}
