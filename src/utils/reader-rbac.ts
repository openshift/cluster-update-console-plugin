import { RBACResult } from '../models/agenticrun';
import { LIGHTSPEED_NAMESPACE } from './constants';

export const OLM_API_GROUP = 'olm.operatorframework.io';
export const CLUSTER_EXTENSION_PLURAL = 'clusterextensions';
export const READER_SA_NAME = 'lightspeed-agent';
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
