import { RBACResult } from '../models/agenticrun';
import { LIGHTSPEED_NAMESPACE } from './constants';

export const OLM_API_GROUP = 'olm.operatorframework.io';
export const CLUSTER_EXTENSION_PLURAL = 'clusterextensions';
export const READER_SA_NAME = 'lightspeed-agent';
export const READER_GRANT_BASE_NAME = 'lightspeed-clusterextension-reader';
export const READ_VERBS = ['get', 'list', 'watch'];

export type ReadRequest = { verb: string; resourceName: string };

// Candidate request profile from the spec (§2.4): named get plus the
// name-filtered list and watch issued by `oc wait`'s ListWatch.
export const candidateRequestsFor = (target: string): ReadRequest[] =>
  READ_VERBS.map((verb) => ({ verb, resourceName: target }));

export type PolicyRule = {
  apiGroups?: string[];
  resources?: string[];
  verbs?: string[];
  resourceNames?: string[];
};

const covers = (list: string[] | undefined, value: string): boolean =>
  !list || list.includes('*') || list.includes(value);

export const ruleSatisfiesRequest = (rule: PolicyRule, request: ReadRequest): boolean => {
  if (!covers(rule.apiGroups, OLM_API_GROUP)) return false;
  if (!covers(rule.resources, CLUSTER_EXTENSION_PLURAL)) return false;
  if (!covers(rule.verbs, request.verb)) return false;
  // A name-restricted rule covers only requests carrying a matching
  // metadata.name selector (named get, filtered list/watch) — spec §2.4.
  return (
    !rule.resourceNames ||
    rule.resourceNames.length === 0 ||
    rule.resourceNames.includes(request.resourceName)
  );
};

export const rulesCoverRequests = (rules: PolicyRule[], requests: ReadRequest[]): boolean =>
  requests.every((request) => rules.some((rule) => ruleSatisfiesRequest(rule, request)));

export type RbacSubject = { kind?: string; name?: string; namespace?: string; apiGroup?: string };
export type RoleRef = { kind?: string; name?: string; apiGroup?: string };

export type ClusterRoleBindingLike = {
  metadata?: { name?: string };
  roleRef?: RoleRef;
  subjects?: RbacSubject[];
};

export type LabelSelector = {
  matchLabels?: Record<string, string>;
  matchExpressions?: {
    key: string;
    operator: 'In' | 'NotIn' | 'Exists' | 'DoesNotExist';
    values?: string[];
  }[];
};

export type ClusterRoleLike = {
  metadata?: { name?: string; labels?: Record<string, string> };
  aggregationRule?: { clusterRoleSelectors?: LabelSelector[] } | null;
  rules?: PolicyRule[] | null;
};

export const isSeedBinding = (
  crb: ClusterRoleBindingLike,
  operatorNamespace: string = LIGHTSPEED_NAMESPACE,
): boolean =>
  (crb.subjects ?? []).some(
    (s) =>
      s.kind === 'ServiceAccount' && s.name === READER_SA_NAME && s.namespace === operatorNamespace,
  );

export const findSeedBindings = (
  crbs: ClusterRoleBindingLike[],
  operatorNamespace: string = LIGHTSPEED_NAMESPACE,
): ClusterRoleBindingLike[] => crbs.filter((crb) => isSeedBinding(crb, operatorNamespace));

export const referencedRoleNames = (seedBindings: ClusterRoleBindingLike[]): string[] => [
  ...new Set(
    seedBindings
      .map((b) => b.roleRef)
      .filter(
        (r): r is RoleRef & { kind: 'ClusterRole'; name: string } =>
          !!r && r.kind === 'ClusterRole' && !!r.name,
      )
      .map((r) => r.name),
  ),
];

export const unionRules = (roles: (ClusterRoleLike | undefined)[]): PolicyRule[] =>
  roles.flatMap((role) => role?.rules ?? []);

const referencesClusterExtensions = (rule: PolicyRule): boolean =>
  (rule.apiGroups ?? []).some((g) => g === OLM_API_GROUP || g === '*') &&
  (rule.resources ?? []).some((r) => r === CLUSTER_EXTENSION_PLURAL || r === '*');

export const normalizeTargetNames = (targets: string[]): string[] =>
  [...new Set(targets.filter((t) => !!t && t.length > 0))].sort();

export const extractOlmTargets = (
  rbac?: RBACResult,
): { touchesOlmV1: boolean; targets: string[] } => {
  const rules: PolicyRule[] = [...(rbac?.clusterScoped ?? []), ...(rbac?.namespaceScoped ?? [])];
  const olmRules = rules.filter(referencesClusterExtensions);
  return {
    touchesOlmV1: olmRules.length > 0,
    targets: normalizeTargetNames(olmRules.flatMap((r) => r.resourceNames ?? [])),
  };
};

// Order-insensitive structural comparison: the API server marshals
// PolicyRule in Go struct-field order (verbs first), which differs from our
// literal's insertion order — JSON.stringify comparisons would break against
// live cluster data.
const sortedStringify = (value: unknown): unknown => {
  if (Array.isArray(value)) return value.map(sortedStringify);
  if (value && typeof value === 'object') {
    return Object.fromEntries(
      Object.keys(value as Record<string, unknown>)
        .sort()
        .map((key) => [key, sortedStringify((value as Record<string, unknown>)[key])]),
    );
  }
  return value;
};

export const jsonDeepEqual = (a: unknown, b: unknown): boolean =>
  JSON.stringify(sortedStringify(a)) === JSON.stringify(sortedStringify(b));

// FNV-1a: short, stable, dependency-free hash for deterministic grant names.
const fnv1a = (input: string): string => {
  let hash = 0x811c9dc5;
  for (let i = 0; i < input.length; i++) {
    hash ^= input.charCodeAt(i);
    hash = Math.imul(hash, 0x01000193) >>> 0;
  }
  return hash.toString(16).padStart(8, '0');
};

export const grantNameFor = (targets: string[]): string =>
  `${READER_GRANT_BASE_NAME}-${fnv1a(normalizeTargetNames(targets).join(','))}`;

const GRANT_LABELS = {
  'app.kubernetes.io/managed-by': 'cluster-update-console-plugin',
};

export const buildReaderClusterRole = (targets: string[]) => ({
  apiVersion: 'rbac.authorization.k8s.io/v1',
  kind: 'ClusterRole',
  metadata: { name: grantNameFor(targets), labels: { ...GRANT_LABELS } },
  rules: [
    {
      apiGroups: [OLM_API_GROUP],
      resources: [CLUSTER_EXTENSION_PLURAL],
      verbs: [...READ_VERBS],
      resourceNames: [...normalizeTargetNames(targets)],
    },
  ],
});

export const buildReaderClusterRoleBinding = (targets: string[]) => ({
  apiVersion: 'rbac.authorization.k8s.io/v1',
  kind: 'ClusterRoleBinding',
  metadata: { name: grantNameFor(targets), labels: { ...GRANT_LABELS } },
  roleRef: {
    apiGroup: 'rbac.authorization.k8s.io',
    kind: 'ClusterRole',
    name: grantNameFor(targets),
  },
  subjects: [{ kind: 'ServiceAccount', name: READER_SA_NAME, namespace: LIGHTSPEED_NAMESPACE }],
});

export const isExactGrantMatch = (
  role: ClusterRoleLike | undefined,
  targets: string[],
): boolean => {
  if (!role) return false;
  if (role.aggregationRule) return false;
  const labels = role.metadata?.labels ?? {};
  if (Object.keys(labels).some((k) => k.startsWith('rbac.authorization.k8s.io/aggregate-to-'))) {
    return false;
  }
  const expected = buildReaderClusterRole(targets);
  return jsonDeepEqual(role.rules ?? [], expected.rules);
};

export const labelSelectorMatches = (
  selector: LabelSelector,
  labels: Record<string, string>,
): boolean => {
  const matchLabels = selector.matchLabels ?? {};
  if (Object.entries(matchLabels).some(([k, v]) => labels[k] !== v)) return false;
  return (selector.matchExpressions ?? []).every((expr) => {
    const has = Object.prototype.hasOwnProperty.call(labels, expr.key);
    switch (expr.operator) {
      case 'In':
        return has && (expr.values ?? []).includes(labels[expr.key]);
      case 'NotIn':
        return !has || !(expr.values ?? []).includes(labels[expr.key]);
      case 'Exists':
        return has;
      case 'DoesNotExist':
        return !has;
      default:
        return false;
    }
  });
};

export const findAggregateSelectorConflicts = (
  roles: ClusterRoleLike[],
  proposedLabels: Record<string, string>,
): string[] =>
  roles
    .filter((role) =>
      (role.aggregationRule?.clusterRoleSelectors ?? []).some((selector) =>
        labelSelectorMatches(selector, proposedLabels),
      ),
    )
    .map((role) => role.metadata?.name ?? '');

export type ReaderGrantStatus = 'notApplicable' | 'quiet' | 'unableToVerify' | 'found' | 'missing';
export type RunTarget = 'local' | 'spoke' | 'unknown';
export type CheckState = 'pending' | 'error' | 'loaded';

export type PrecedenceInput = {
  apiServed: boolean;
  topology: CheckState;
  runTarget: RunTarget;
  touchesOlmV1: boolean;
  bindings: CheckState;
  roles: CheckState;
  coverage: boolean | undefined;
  tier2Enabled: boolean;
};

// Spec §2.5: applicability is confirmed before coverage is scored; positive
// evidence wins over unrelated pending watches, but a failed watch is never
// overridden — console keeps the previous list data when a refresh fails, so
// cached rules must not confirm coverage; a negative verdict requires
// complete inspection and the Tier 2 gate.
export const resolveReaderGrantStatus = (input: PrecedenceInput): ReaderGrantStatus => {
  if (!input.apiServed || input.runTarget === 'spoke' || !input.touchesOlmV1) {
    return 'notApplicable';
  }
  if (input.topology === 'pending' || input.bindings === 'pending') return 'quiet';
  if (input.topology === 'error' || input.runTarget === 'unknown') return 'unableToVerify';
  if (input.bindings === 'error' || input.roles === 'error') return 'unableToVerify';
  if (input.coverage === true) return 'found';
  if (input.roles === 'pending') return 'unableToVerify';
  if (input.coverage === undefined) return 'unableToVerify';
  if (!input.tier2Enabled) return 'unableToVerify';
  return 'missing';
};

// Machine-readable conflict and deviation codes: the pure module never
// renders text; the UI translates codes at render time (i18n).
export type PreCheckConflict =
  | { code: 'bindingNameExists'; roleName: string }
  | { code: 'clusterRoleBindingReferences'; roleName: string }
  | { code: 'roleBindingReferences'; roleName: string }
  | { code: 'aggregateSelector'; roleNames: string[] }
  | { code: 'roleNameContentMismatch'; roleName: string };

export type RoleSubmissionDeviation = 'nameNotConflictChecked' | 'rulesDiffer';
export type BindingSubmissionDeviation =
  | 'nameNotConflictChecked'
  | 'roleRefDiffers'
  | 'subjectsDiffer';

export type ReviewPreCheck = {
  outcome: 'offer' | 'resume' | 'conflict' | 'withdraw' | 'manual-guidance';
  conflicts: PreCheckConflict[];
  reused: boolean;
};

export const reviewPreCheck = (args: {
  targets: string[];
  planStatus: ReaderGrantStatus;
  runTarget: RunTarget;
  checksReadable: boolean;
  existingRole?: ClusterRoleLike;
  existingBindings: ClusterRoleBindingLike[];
  clusterRoleBindingsReferencingRole: ClusterRoleBindingLike[];
  roleBindingsReferencingRole: { name?: string; namespace?: string }[];
  allRoles: ClusterRoleLike[];
}): ReviewPreCheck => {
  if (args.planStatus !== 'missing' || args.runTarget !== 'local') {
    return { outcome: 'withdraw', conflicts: [], reused: false };
  }
  if (!args.checksReadable) return { outcome: 'manual-guidance', conflicts: [], reused: false };

  const roleName = grantNameFor(args.targets);
  const conflicts: PreCheckConflict[] = [];
  if (args.existingBindings.length > 0) {
    conflicts.push({ code: 'bindingNameExists', roleName });
  }
  if (args.clusterRoleBindingsReferencingRole.length > 0) {
    conflicts.push({ code: 'clusterRoleBindingReferences', roleName });
  }
  if (args.roleBindingsReferencingRole.length > 0) {
    conflicts.push({ code: 'roleBindingReferences', roleName });
  }
  const aggregate = findAggregateSelectorConflicts(
    args.allRoles,
    buildReaderClusterRole(args.targets).metadata?.labels ?? {},
  );
  if (aggregate.length > 0) {
    conflicts.push({ code: 'aggregateSelector', roleNames: aggregate });
  }

  if (args.existingRole) {
    if (!isExactGrantMatch(args.existingRole, args.targets) || conflicts.length > 0) {
      conflicts.unshift({ code: 'roleNameContentMismatch', roleName });
      return { outcome: 'conflict', conflicts, reused: false };
    }
    return { outcome: 'resume', conflicts: [], reused: true };
  }
  if (conflicts.length > 0) return { outcome: 'conflict', conflicts, reused: false };
  return { outcome: 'offer', conflicts: [], reused: false };
};

export type Step2Conflict =
  | { code: 'bindingNameExists'; roleName: string }
  | { code: 'roleNameContentMismatch'; roleName: string };

export const step2State = (args: {
  targets: string[];
  existingRole?: ClusterRoleLike;
  existingBindings: ClusterRoleBindingLike[];
}): { enabled: boolean; conflicts: Step2Conflict[] } => {
  const roleName = grantNameFor(args.targets);
  const conflicts: Step2Conflict[] = [];
  if (args.existingBindings.length > 0) {
    conflicts.push({ code: 'bindingNameExists', roleName });
  }
  if (args.existingRole && !isExactGrantMatch(args.existingRole, args.targets)) {
    conflicts.push({ code: 'roleNameContentMismatch', roleName });
  }
  return {
    enabled: isExactGrantMatch(args.existingRole, args.targets) && conflicts.length === 0,
    conflicts,
  };
};

export type ParsedSubmission = {
  metadata?: { name?: string };
  rules?: unknown;
  roleRef?: unknown;
  subjects?: unknown;
};

export const validateRoleSubmission = (
  parsed: ParsedSubmission | undefined,
  targets: string[],
): RoleSubmissionDeviation[] => {
  const deviations: RoleSubmissionDeviation[] = [];
  const expected = buildReaderClusterRole(targets);
  if (parsed?.metadata?.name !== expected.metadata.name) {
    deviations.push('nameNotConflictChecked');
  }
  if (!jsonDeepEqual(parsed?.rules ?? [], expected.rules)) {
    deviations.push('rulesDiffer');
  }
  return deviations;
};

export const validateBindingSubmission = (
  parsed: ParsedSubmission | undefined,
  targets: string[],
): BindingSubmissionDeviation[] => {
  const deviations: BindingSubmissionDeviation[] = [];
  const expected = buildReaderClusterRoleBinding(targets);
  if (parsed?.metadata?.name !== expected.metadata.name) {
    deviations.push('nameNotConflictChecked');
  }
  if (!jsonDeepEqual(parsed?.roleRef ?? {}, expected.roleRef)) {
    deviations.push('roleRefDiffers');
  }
  if (!jsonDeepEqual(parsed?.subjects ?? [], expected.subjects)) {
    deviations.push('subjectsDiffer');
  }
  return deviations;
};
