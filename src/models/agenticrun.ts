import {
  K8sModel,
  K8sResourceCommon,
  K8sResourceCondition,
  getGroupVersionKindForModel,
} from '@openshift-console/dynamic-plugin-sdk';
import { AgenticRunSpec, AgenticRunStatus } from './generated/agenticruns';
import { AgenticRunApprovalSpec, AgenticRunApprovalStatus } from './generated/agenticrunapprovals';
import { ApprovalPolicySpec } from './generated/approvalpolicies';
import { AnalysisResultSpec, AnalysisResultStatus } from './generated/analysisresults';

// --- K8s Models ---

export const LightspeedAgenticRunModel: K8sModel = {
  apiGroup: 'agentic.openshift.io',
  apiVersion: 'v1alpha1',
  kind: 'AgenticRun',
  plural: 'agenticruns',
  abbr: 'LSAR',
  namespaced: true,
  label: 'AgenticRun',
  labelPlural: 'AgenticRuns',
};

export const AgenticRunApprovalModel: K8sModel = {
  apiGroup: 'agentic.openshift.io',
  apiVersion: 'v1alpha1',
  kind: 'AgenticRunApproval',
  plural: 'agenticrunapprovals',
  abbr: 'PA',
  namespaced: true,
  label: 'AgenticRunApproval',
  labelPlural: 'AgenticRunApprovals',
};

export const AnalysisResultModel: K8sModel = {
  apiGroup: 'agentic.openshift.io',
  apiVersion: 'v1alpha1',
  kind: 'AnalysisResult',
  plural: 'analysisresults',
  abbr: 'AR',
  namespaced: true,
  label: 'AnalysisResult',
  labelPlural: 'AnalysisResults',
};

export const ExecutionResultModel: K8sModel = {
  apiGroup: 'agentic.openshift.io',
  apiVersion: 'v1alpha1',
  kind: 'ExecutionResult',
  plural: 'executionresults',
  abbr: 'ER',
  namespaced: true,
  label: 'ExecutionResult',
  labelPlural: 'ExecutionResults',
};

export const ApprovalPolicyModel: K8sModel = {
  apiGroup: 'agentic.openshift.io',
  apiVersion: 'v1alpha1',
  kind: 'ApprovalPolicy',
  plural: 'approvalpolicies',
  abbr: 'AP',
  namespaced: false,
  label: 'ApprovalPolicy',
  labelPlural: 'ApprovalPolicies',
};

export const LightspeedAgenticRunGVK = getGroupVersionKindForModel(LightspeedAgenticRunModel);
export const AgenticRunApprovalGVK = getGroupVersionKindForModel(AgenticRunApprovalModel);
export const AnalysisResultGVK = getGroupVersionKindForModel(AnalysisResultModel);
export const ExecutionResultGVK = getGroupVersionKindForModel(ExecutionResultModel);
export const ApprovalPolicyGVK = getGroupVersionKindForModel(ApprovalPolicyModel);

// --- Resource Types (composed from generated CRD types + K8sResourceCommon) ---

export type LightspeedAgenticRun = K8sResourceCommon & {
  // targetCluster (spoke support) exists on the CRD but predates the
  // checked-in generated types; extend locally until they are regenerated.
  spec: AgenticRunSpec & { targetCluster?: string };
  status?: AgenticRunStatus;
};

export type LightspeedAgenticRunApproval = K8sResourceCommon & {
  spec?: AgenticRunApprovalSpec;
  status?: AgenticRunApprovalStatus;
};

export type LightspeedAnalysisResult = K8sResourceCommon & {
  spec: AnalysisResultSpec;
  status?: AnalysisResultStatus;
};

export type ExecutionActionTaken = {
  type: string;
  description: string;
  outcome: 'Succeeded' | 'Failed';
  output?: string;
  error?: string;
};

export type LightspeedExecutionResult = K8sResourceCommon & {
  spec: { agenticRunName: string };
  status?: {
    actionsTaken?: ExecutionActionTaken[];
    failureReason?: string;
  };
};

export type LightspeedApprovalPolicy = K8sResourceCommon & {
  spec: ApprovalPolicySpec;
};

// --- Phase derivation ---
// The CRD has no status.phase field. Derive it from status.conditions.

export type AgenticRunPhase =
  | 'Pending'
  | 'Analyzing'
  | 'Analysed'
  | 'Proposed'
  | 'Approved'
  | 'Denied'
  | 'EmergencyStopped'
  | 'Executing'
  | 'AwaitingSync'
  | 'Verifying'
  | 'Completed'
  | 'Failed'
  | 'Escalating'
  | 'Escalated';

export const ACTIVE_AGENTIC_RUN_PHASES = new Set<AgenticRunPhase>([
  'Analyzing',
  'Analysed',
  'Proposed',
  'Approved',
  'Executing',
  'AwaitingSync',
  'Verifying',
  'Completed',
  'Escalating',
  'Escalated',
  'Failed',
  'EmergencyStopped',
]);

export const derivePhase = (agenticRun?: LightspeedAgenticRun): AgenticRunPhase => {
  const conditions = agenticRun?.status?.conditions ?? [];
  const find = (type: string) => conditions.find((c: K8sResourceCondition) => c.type === type);

  const escalated = find('Escalated');
  const denied = find('Denied');
  const verified = find('Verified');
  const executed = find('Executed');
  const analyzed = find('Analyzed');

  // Terminal states first
  if (find('EmergencyStopped')?.status === 'True') return 'EmergencyStopped';
  if (escalated?.status === 'True') return 'Escalated';
  if (denied?.status === 'True') return 'Denied';

  // Escalation in-progress (Verified=False triggers Escalated=Unknown)
  if (escalated?.status === 'Unknown') return 'Escalating';
  if (escalated?.status === 'False') return 'Failed';

  // Analysis-only runs: execution and verification are Skipped
  const executionSkipped = executed?.reason === 'Skipped';
  const verificationSkipped = verified?.reason === 'Skipped';
  if (analyzed?.status === 'True' && executionSkipped && verificationSkipped) {
    return 'Analysed';
  }

  // Lifecycle in reverse order: True=done, Unknown=in-progress, False=failed
  if (verified?.status === 'True') return 'Completed';
  if (verified?.status === 'Unknown') return 'Verifying';
  if (verified?.status === 'False') return 'Failed';

  if (executed?.status === 'True') return 'AwaitingSync';
  if (executed?.status === 'Unknown') return 'Executing';
  if (executed?.status === 'False') return 'Failed';

  const approved = find('Approved');
  if (approved?.status === 'True') return 'Approved';
  if (approved?.status === 'False') return 'Denied';

  if (analyzed?.status === 'True')
    return analyzed.reason === 'NoActionRequired' ? 'Analysed' : 'Proposed';
  if (analyzed?.status === 'Unknown') return 'Analyzing';
  if (analyzed?.status === 'False') return 'Failed';

  return 'Pending';
};

const STAGE_LABELS: Record<string, string> = {
  Analyzed: 'Analysis',
  Executed: 'Execution',
  Verified: 'Verification',
  Escalated: 'Escalation',
};

export const getFailedStage = (
  agenticRun?: LightspeedAgenticRun,
): { label: string; message?: string } => {
  const conditions = agenticRun?.status?.conditions ?? [];
  const failed = conditions.find(
    (c: K8sResourceCondition) => c.status === 'False' && STAGE_LABELS[c.type],
  );
  return {
    label: failed ? STAGE_LABELS[failed.type] : 'Unknown',
    message: (failed as { message?: string })?.message,
  };
};

// --- Phase display ---

export type PhaseDisplay = {
  color: 'grey' | 'blue' | 'teal' | 'orange' | 'purple' | 'green' | 'red' | 'orangered';
  label: string;
};

export const getPhaseDisplay = (phase?: AgenticRunPhase | string): PhaseDisplay => {
  switch (phase) {
    case 'Pending':
      return { color: 'grey', label: 'Pending' };
    case 'Analyzing':
      return { color: 'blue', label: 'Analyzing' };
    case 'Analysed':
      return { color: 'teal', label: 'Analysed' };
    case 'Proposed':
      return { color: 'teal', label: 'Proposed' };
    case 'Approved':
      return { color: 'blue', label: 'Approved' };
    case 'Executing':
      return { color: 'purple', label: 'Executing' };
    case 'Verifying':
      return { color: 'blue', label: 'Verifying' };
    case 'Completed':
      return { color: 'green', label: 'Completed' };
    case 'Failed':
      return { color: 'red', label: 'Failed' };
    case 'EmergencyStopped':
      return { color: 'red', label: 'Emergency stopped' };
    case 'Denied':
      return { color: 'red', label: 'Denied' };
    case 'AwaitingSync':
      return { color: 'teal', label: 'Awaiting verification' };
    case 'Escalating':
      return { color: 'orange', label: 'Escalating' };
    case 'Escalated':
      return { color: 'orangered', label: 'Escalated' };
    default:
      return { color: 'grey', label: phase || 'Unknown' };
  }
};

export type DecisionDisplayEntry = {
  label: string;
  color: 'green' | 'orange' | 'red' | 'purple';
};

export const DECISION_DISPLAY: Record<string, DecisionDisplayEntry> = {
  recommend: { label: 'RECOMMEND', color: 'green' },
  caution: { label: 'CAUTION', color: 'orange' },
  block: { label: 'NOT RECOMMENDED', color: 'red' },
  escalate: { label: 'ESCALATE', color: 'purple' },
};

export const getDecisionDisplay = (decision?: string): DecisionDisplayEntry =>
  DECISION_DISPLAY[decision?.toLowerCase() ?? ''] ?? {
    label: (decision ?? '').toUpperCase(),
    color: 'purple' as const,
  };

export const getRiskColor = (risk?: string): 'green' | 'orange' | 'red' | 'grey' => {
  switch (risk?.toLowerCase()) {
    case 'low':
      return 'green';
    case 'medium':
      return 'orange';
    case 'high':
    case 'critical':
      return 'red';
    default:
      return 'grey';
  }
};

// --- Remediation Options (Default mode analysis) ---
// Re-export types from generated schema for consistency

export type { DiagnosisResult, TokenUsage, ActionRequiredValue } from './generated/analysisresults';

export type ProposedAction = {
  command?: string;
  type: string;
  description: string;
};

export type RemediationPlan = {
  description: string;
  estimatedImpact?: string;
  actions: ProposedAction[];
  risk?: 'Low' | 'Medium' | 'High' | 'Critical';
  reversible?: 'Reversible' | 'Irreversible' | 'Partial';
  rollbackPlan?: {
    description: string;
    command?: string;
  };
};

export type VerificationPlan = {
  description: string;
  steps?: Array<{
    name: string;
    type: string;
    command?: string;
    expected?: string;
  }>;
};

export type RBACRule = {
  namespace?: string;
  apiGroups: string[];
  resources: string[];
  resourceNames?: string[];
  verbs: string[];
  justification: string;
};

export type RBACResult = {
  namespaceScoped?: RBACRule[];
  clusterScoped?: RBACRule[];
};

export type RemediationOption = {
  title: string;
  summary?: string;
  components?: Record<string, unknown>;
  diagnosis?: import('./generated/analysisresults').DiagnosisResult;
  remediationPlan?: RemediationPlan;
  verification?: VerificationPlan;
  rbac?: RBACResult;
};

// --- Adapter components (Minimal mode - legacy typed components) ---

export type AdapterComponent = {
  type: string;
  [key: string]: unknown;
};

// eslint-disable-next-line @typescript-eslint/no-explicit-any
export type AnalysisDataPayload = Record<string, any>;

export type AnalysisData = {
  options: RemediationOption[];
  components: AdapterComponent[];
  diagnosis?: import('./generated/analysisresults').DiagnosisResult;
  analysisData?: AnalysisDataPayload;
};

export const getAnalysisDataFromResult = (result?: LightspeedAnalysisResult): AnalysisData => {
  if (!result?.status?.options?.length) {
    return {
      options: [],
      components: [],
      ...(result?.status?.diagnosis && { diagnosis: result.status.diagnosis }),
    };
  }

  const options = result.status.options as RemediationOption[];
  const firstOption = result.status.options[0];
  const comp = firstOption.components;

  // For backward compatibility with Minimal mode, extract components from first option
  // components is an array of typed adapter components directly
  if (Array.isArray(comp)) {
    return {
      options,
      components: comp as AdapterComponent[],
    };
  }

  // components is an object — check for nested analysisData key
  const raw = (comp as AnalysisDataPayload)?.analysisData;
  if (Array.isArray(raw)) {
    return {
      options,
      components: raw as AdapterComponent[],
    };
  }

  // Legacy flat object — wrap in components for backward compat
  return {
    options,
    components: [],
    analysisData: raw as AnalysisDataPayload | undefined,
  };
};

export const ACTION_TYPES = {
  prerequisite: 'prerequisite',
  upgrade: 'upgrade',
  monitor: 'monitor',
} as const;

export const FINDING_CHECKS = {
  clusterConditions: 'cluster_conditions',
  operatorHealth: 'operator_health',
  apiDeprecations: 'api_deprecations',
  olmOperatorLifecycle: 'olm_operator_lifecycle',
} as const;

export const SEVERITY_COLORS: Record<string, 'red' | 'orange' | 'blue'> = {
  blocker: 'red',
  warning: 'orange',
  info: 'blue',
};

export const SEVERITY_LABELS: Record<string, string> = {
  blocker: 'Blocker',
  warning: 'Warning',
  info: 'Info',
};

export const COMPONENT_TYPES = {
  readinessSummary: 'ota_readiness_summary',
  finding: 'ota_finding',
  olmOperatorStatus: 'ota_olm_operator_status',
} as const;

export type ReadinessCheck = {
  name: string;
  status: 'pass' | 'warn' | 'fail' | 'error';
  detail?: string;
};

export type OtaReadinessSummary = AdapterComponent & {
  type: typeof COMPONENT_TYPES.readinessSummary;
  decision: 'recommend' | 'caution' | 'block' | 'escalate';
  checks: ReadinessCheck[];
};

export type OtaFinding = AdapterComponent & {
  type: typeof COMPONENT_TYPES.finding;
  severity: 'blocker' | 'warning' | 'info';
  check: string;
  detail: string;
  affectedResources?: string[];
  prerequisite?: string;
  verifyCommand?: string;
};

export const getReadinessSummary = (
  components: AdapterComponent[],
): OtaReadinessSummary | undefined =>
  components.find((c) => c.type === COMPONENT_TYPES.readinessSummary) as
    | OtaReadinessSummary
    | undefined;

export const getFindings = (components: AdapterComponent[]): OtaFinding[] =>
  components.filter((c) => c.type === COMPONENT_TYPES.finding) as OtaFinding[];

export const SUPPORT_PHASES = {
  fullSupport: 'Full Support',
  maintenance: 'Maintenance Support',
  endOfLife: 'End of life',
} as const;

export type SupportPhase = (typeof SUPPORT_PHASES)[keyof typeof SUPPORT_PHASES];

export type OtaOlmOperatorLifecycle = {
  productName?: string;
  supportPhase?: SupportPhase;
  ocpVersions?: string;
  maintenanceEnds?: string;
};

export type OtaOlmOperator = {
  name: string;
  namespace: string;
  displayName?: string;
  installedVersion?: string;
  channel?: string;
  source?: string;
  installPlanApproval?: 'Automatic' | 'Manual';
  pendingUpgrade?: boolean;
  pendingVersion?: string;
  compatibleWithTarget?: boolean;
  availableChannels?: string[];
  ocpCompat?: { min?: string; max?: string };
  lifecycle?: OtaOlmOperatorLifecycle;
};

export type OtaOlmOperatorStatusSummary = {
  totalOperators: number;
  pendingUpgrades: number;
  manualApproval: number;
  incompatibleWithTarget: number;
};

export type OtaOlmOperatorStatus = AdapterComponent & {
  type: typeof COMPONENT_TYPES.olmOperatorStatus;
  operators: OtaOlmOperator[];
  summary: OtaOlmOperatorStatusSummary;
};

export const getOlmOperatorStatus = (
  components: AdapterComponent[],
): OtaOlmOperatorStatus | undefined =>
  components.find((c) => c.type === COMPONENT_TYPES.olmOperatorStatus) as
    | OtaOlmOperatorStatus
    | undefined;

const SEVERITY_ORDER: Record<string, number> = {
  blocker: 0,
  warning: 1,
  info: 2,
};

export const sortFindings = (findings: OtaFinding[]): OtaFinding[] =>
  [...findings].sort(
    (a, b) => (SEVERITY_ORDER[a.severity] ?? 3) - (SEVERITY_ORDER[b.severity] ?? 3),
  );

// --- Default Mode Helpers ---

export const hasDefaultModeData = (option?: RemediationOption): boolean =>
  !!option?.diagnosis || !!option?.remediationPlan;

export const hasRemediationPlan = (result?: LightspeedAnalysisResult): boolean => {
  if (!result?.status?.options?.length) return false;
  return result.status.options.some((opt) => !!opt.remediationPlan);
};
