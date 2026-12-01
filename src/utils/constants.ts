export const PLUGIN_NAME = 'cluster-update-console-plugin';
export const I18N_NAMESPACE = 'plugin__cluster-update-console-plugin';
export const CSS_PREFIX = 'cluster-update-plugin';
export const LIGHTSPEED_NAMESPACE = 'openshift-lightspeed';

export const LABELS = {
  source: 'agentic.openshift.io/source',
  currentVersion: 'agentic.openshift.io/current-version',
  targetVersion: 'agentic.openshift.io/target-version',
  updateType: 'agentic.openshift.io/update-type',
} as const;

export const ANNOTATIONS = {
  proposeUpdate: 'agentic.openshift.io/propose-update',
} as const;

// Analysed is NOT terminal — user still needs to approve/deny the upgrade.
export const TERMINAL_PHASES = new Set([
  'Completed',
  'Failed',
  'Denied',
  'Escalated',
  'EmergencyStopped',
]);

export const isTerminalPhase = (phase?: string): boolean => !phase || TERMINAL_PHASES.has(phase);

// Spec §1 maturity gating: Tier 2 (definitive `missing` verdicts and the
// guided create flow) is enabled only after the release acceptance checks
// pass on the supported Lightspeed release. Off by default.
export const READER_GRANT_TIER_2_ENABLED = false;
