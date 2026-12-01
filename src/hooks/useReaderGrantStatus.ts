import { useK8sModels, useK8sWatchResource } from '@openshift-console/dynamic-plugin-sdk';
import {
  LightspeedAgenticRun,
  LightspeedAgenticRunGVK,
  RemediationOption,
} from '../models/agenticrun';
import { LIGHTSPEED_NAMESPACE, READER_GRANT_TIER_2_ENABLED } from '../utils/constants';
import {
  ClusterRoleBindingLike,
  ClusterRoleLike,
  OLM_API_GROUP,
  CLUSTER_EXTENSION_PLURAL,
  RunTarget,
  ReaderGrantStatus,
  candidateRequestsFor,
  extractOlmTargets,
  findSeedBindings,
  referencedRoleNames,
  rulesCoverRequests,
  resolveReaderGrantStatus,
  unionRules,
} from '../utils/reader-rbac';

const CLUSTER_EXTENSION_GVK = { group: OLM_API_GROUP, version: 'v1', kind: 'ClusterExtension' };
const CLUSTER_ROLE_BINDING_GVK = {
  group: 'rbac.authorization.k8s.io',
  version: 'v1',
  kind: 'ClusterRoleBinding',
};
const CLUSTER_ROLE_GVK = { group: 'rbac.authorization.k8s.io', version: 'v1', kind: 'ClusterRole' };

export type ReaderGrantState = {
  planStatus: ReaderGrantStatus;
  inventoryAdvisory: boolean;
  touchesOlmV1: boolean;
  targets: string[];
  runTarget: RunTarget;
  crbs: ClusterRoleBindingLike[];
  seedBindings: ClusterRoleBindingLike[];
  rolesByName: Record<string, ClusterRoleLike>;
  rbacReadable: boolean;
};

export const useReaderGrantStatus = ({
  run,
  selectedOption,
}: {
  run?: LightspeedAgenticRun;
  selectedOption?: RemediationOption;
}): ReaderGrantState => {
  // The SDK returns [models, inFlight]: true while discovery is pending,
  // false once it finishes. Inverting the polarity would skip every RBAC
  // watch after discovery completes and leave the advisory quiet.
  const [models, modelsInFlight] = useK8sModels();
  const modelsLoaded = !modelsInFlight;

  const apiServed = Object.values(models ?? {}).some(
    (model) => model?.apiGroup === OLM_API_GROUP && model?.plural === CLUSTER_EXTENSION_PLURAL,
  );

  const { touchesOlmV1, targets } = extractOlmTargets(selectedOption?.rbac);
  const runTarget: RunTarget = run ? (run.spec?.targetCluster ? 'spoke' : 'local') : 'unknown';

  // Spec §2.3.5: skip irrelevant watches. A null query makes the SDK return
  // [undefined, true, undefined] without dispatching a watch — no websocket
  // traffic, no 403/404 noise on clusters without OLMv1 or for spoke runs.
  // The precedence function gates on the same conditions first, so a skipped
  // watch (loaded, empty) can never change the verdict.
  const rbacApplicable = modelsLoaded && apiServed && touchesOlmV1 && runTarget !== 'spoke';
  const [inventory, inventoryLoaded, inventoryError] = useK8sWatchResource<
    { metadata?: { name?: string } }[]
  >(
    modelsLoaded && apiServed && targets.length === 0
      ? { groupVersionKind: CLUSTER_EXTENSION_GVK, isList: true, namespaced: false }
      : null,
  );
  const [crbs, crbsLoaded, crbsError] = useK8sWatchResource<ClusterRoleBindingLike[]>(
    rbacApplicable
      ? { groupVersionKind: CLUSTER_ROLE_BINDING_GVK, isList: true, namespaced: false }
      : null,
  );
  const [roles, rolesLoaded, rolesError] = useK8sWatchResource<ClusterRoleLike[]>(
    rbacApplicable ? { groupVersionKind: CLUSTER_ROLE_GVK, isList: true, namespaced: false } : null,
  );
  // Watched directly via the SDK primitive rather than the useAgenticRuns
  // wrapper: only loaded/error is needed here, and consumer tests mock the
  // useAgenticRuns module narrowly.
  const [, runsLoaded, runsError] = useK8sWatchResource<LightspeedAgenticRun[]>(
    rbacApplicable
      ? {
          groupVersionKind: LightspeedAgenticRunGVK,
          isList: true,
          namespaced: true,
          namespace: LIGHTSPEED_NAMESPACE,
        }
      : null,
  );
  const seedBindings = findSeedBindings(crbs ?? []);
  const rolesByName: Record<string, ClusterRoleLike> = {};
  (roles ?? []).forEach((role) => {
    if (role?.metadata?.name) rolesByName[role.metadata.name] = role;
  });
  const referenced = referencedRoleNames(seedBindings);
  const union = unionRules(referenced.map((name) => rolesByName[name]));
  const coverage =
    touchesOlmV1 && targets.length > 0
      ? targets.every((target) => rulesCoverRequests(union, candidateRequestsFor(target)))
      : undefined;

  const planStatus: ReaderGrantStatus = !modelsLoaded
    ? 'quiet'
    : resolveReaderGrantStatus({
        apiServed,
        topology: runsError ? 'error' : runsLoaded ? 'loaded' : 'pending',
        runTarget,
        touchesOlmV1,
        bindings: crbsError ? 'error' : crbsLoaded ? 'loaded' : 'pending',
        roles: rolesError ? 'error' : rolesLoaded ? 'loaded' : 'pending',
        coverage,
        tier2Enabled: READER_GRANT_TIER_2_ENABLED,
      });

  return {
    planStatus,
    inventoryAdvisory: inventoryLoaded && !inventoryError && (inventory ?? []).length > 0,
    touchesOlmV1,
    targets,
    runTarget,
    crbs: crbs ?? [],
    seedBindings,
    rolesByName,
    rbacReadable: crbsLoaded && !crbsError && rolesLoaded && !rolesError,
  };
};
