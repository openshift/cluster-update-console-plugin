import * as React from 'react';
import { useTranslation } from 'react-i18next';
import {
  Alert,
  Button,
  Modal,
  ModalBody,
  ModalFooter,
  ModalHeader,
  Content,
  ContentVariants,
  Stack,
  StackItem,
} from '@patternfly/react-core';
import {
  ResourceYAMLEditor,
  k8sCreate,
  useK8sModel,
  useK8sWatchResource,
} from '@openshift-console/dynamic-plugin-sdk';
import { load as yamlLoad } from 'js-yaml';
import {
  BindingSubmissionDeviation,
  ClusterRoleBindingLike,
  ClusterRoleLike,
  PreCheckConflict,
  ParsedSubmission,
  ReaderGrantStatus,
  RoleSubmissionDeviation,
  RunTarget,
  buildReaderClusterRole,
  buildReaderClusterRoleBinding,
  grantNameFor,
  isExactGrantMatch,
  isSeedBinding,
  reviewPreCheck,
  step2State,
  validateBindingSubmission,
  validateRoleSubmission,
} from '../../utils/reader-rbac';
import { I18N_NAMESPACE } from '../../utils/constants';
import { getErrorMessage } from '../../utils/error';

const CLUSTER_ROLE_GVK = {
  group: 'rbac.authorization.k8s.io',
  version: 'v1',
  kind: 'ClusterRole',
};
const CLUSTER_ROLE_BINDING_GVK = {
  group: 'rbac.authorization.k8s.io',
  version: 'v1',
  kind: 'ClusterRoleBinding',
};
const ROLE_BINDING_GVK = { group: 'rbac.authorization.k8s.io', version: 'v1', kind: 'RoleBinding' };

export type ReviewRbacModalProps = {
  onClose: () => void;
  targets: string[];
  planStatus: ReaderGrantStatus;
  runTarget: RunTarget;
  crbs: ClusterRoleBindingLike[];
  rolesByName: Record<string, ClusterRoleLike>;
  rbacReadable: boolean;
};

export const ReviewRbacModal: React.FC<ReviewRbacModalProps> = ({
  onClose,
  targets,
  planStatus,
  runTarget,
  crbs,
  rolesByName,
  rbacReadable,
}) => {
  const { t } = useTranslation(I18N_NAMESPACE);
  const [roleBindings, roleBindingsLoaded, roleBindingsError] = useK8sWatchResource<
    {
      metadata?: { name?: string; namespace?: string };
      roleRef?: { kind?: string; name?: string };
    }[]
  >({ groupVersionKind: ROLE_BINDING_GVK, isList: true, namespaced: true });
  const [roleYaml, setRoleYaml] = React.useState<string>();
  const [bindingYaml, setBindingYaml] = React.useState<string>();
  const [step, setStep] = React.useState<1 | 2>(1);
  const [createError, setCreateError] = React.useState<string>();
  const [creating, setCreating] = React.useState(false);
  const [clusterRoleModel] = useK8sModel(CLUSTER_ROLE_GVK);
  const [clusterRoleBindingModel] = useK8sModel(CLUSTER_ROLE_BINDING_GVK);

  const roleName = grantNameFor(targets);
  const role = buildReaderClusterRole(targets);
  const binding = buildReaderClusterRoleBinding(targets);
  const existingRole = rolesByName[roleName];
  const existingBindings = (crbs ?? []).filter((b) => b?.metadata?.name === roleName);
  const clusterRoleBindingsReferencingRole = (crbs ?? []).filter(
    (b) =>
      b?.roleRef?.kind === 'ClusterRole' &&
      b?.roleRef?.name === roleName &&
      b?.metadata?.name !== roleName,
  );
  const roleBindingsReferencingRole = (roleBindings ?? [])
    .filter((rb) => rb?.roleRef?.kind === 'ClusterRole' && rb?.roleRef?.name === roleName)
    .map((rb) => ({ name: rb.metadata?.name, namespace: rb.metadata?.namespace }));

  // Point-in-time snapshot at open: names that existed before this flow ran
  // distinguish "created" from "reused" in the post-apply summary. The modal
  // is conditionally mounted, so mount-time state captures the moment of open.
  const [initialRole] = React.useState(existingRole);
  const [initialBindingExisted] = React.useState(existingBindings.length > 0);

  const preCheck = reviewPreCheck({
    targets,
    planStatus,
    runTarget,
    checksReadable: rbacReadable && roleBindingsLoaded && !roleBindingsError,
    existingRole,
    existingBindings,
    clusterRoleBindingsReferencingRole,
    roleBindingsReferencingRole,
    allRoles: Object.values(rolesByName ?? {}),
  });

  const s2 = step2State({ targets, existingRole, existingBindings });
  React.useEffect(() => {
    if (s2.enabled && preCheck.outcome !== 'conflict' && preCheck.outcome !== 'withdraw') {
      setStep(2);
    }
  }, [s2.enabled, preCheck.outcome]);

  const parse = (content: string | undefined): ParsedSubmission | undefined => {
    if (!content) return undefined;
    try {
      return yamlLoad(content) as ParsedSubmission | undefined;
    } catch {
      return undefined;
    }
  };
  const roleDeviations = roleYaml ? validateRoleSubmission(parse(roleYaml), targets) : [];
  const bindingDeviations = bindingYaml
    ? validateBindingSubmission(parse(bindingYaml), targets)
    : [];

  const bindingExists = existingBindings.length > 0;
  // Completed apply: a binding with the derived name referencing the verified
  // exact-match role AND naming the lightspeed-agent subject — a same-name
  // binding may reference the role while granting a different identity, which
  // leaves the plan reporting missing access. The same watches that flip
  // coverage to `found` populate this, so the summary is shown ahead of any
  // pre-create verdict.
  const grantComplete =
    bindingExists &&
    !!existingBindings.find(
      (b) => b.roleRef?.kind === 'ClusterRole' && b.roleRef?.name === roleName && isSeedBinding(b),
    ) &&
    isExactGrantMatch(existingRole, targets);

  // The editor's default Create handler issues the create and then navigates
  // to the new resource, which would take the admin away from the review
  // between steps. Passing onSave takes over the create instead: the resource
  // is created in place and the live watches advance the flow (the role flips
  // step 2 on, the binding completes the grant).
  const submitCreate = (model: { kind?: string } | undefined) => async (content: string) => {
    if (creating) return;
    let parsed: ParsedSubmission | undefined;
    try {
      parsed = yamlLoad(content) as ParsedSubmission | undefined;
    } catch {
      setCreateError(t('Error parsing YAML.'));
      return;
    }
    if (!parsed || typeof parsed !== 'object' || !model) {
      setCreateError(t('The manifest could not be submitted.'));
      return;
    }
    setCreating(true);
    setCreateError(undefined);
    try {
      // The SDK exports k8sCreateResource under the name k8sCreate; it takes
      // an options object.
      await k8sCreate({ model: model as never, data: parsed as never });
    } catch (err) {
      setCreateError(getErrorMessage(err));
    } finally {
      setCreating(false);
    }
  };

  // The pure module returns machine-readable codes; translation happens here.
  const renderConflict = (conflict: PreCheckConflict): string => {
    switch (conflict.code) {
      case 'bindingNameExists':
        return t('ClusterRoleBinding "{{name}}" already exists', { name: conflict.roleName });
      case 'clusterRoleBindingReferences':
        return t('A ClusterRoleBinding already references ClusterRole "{{name}}"', {
          name: conflict.roleName,
        });
      case 'roleBindingReferences':
        return t('RoleBinding(s) already reference ClusterRole "{{name}}"', {
          name: conflict.roleName,
        });
      case 'aggregateSelector':
        return t('Aggregation selector on ClusterRole(s) {{names}} would pick up this role', {
          names: conflict.roleNames.join(', '),
        });
      case 'roleNameContentMismatch':
        return t('ClusterRole "{{name}}" already exists with different content or references', {
          name: conflict.roleName,
        });
    }
  };

  const renderDeviation = (
    deviation: RoleSubmissionDeviation | BindingSubmissionDeviation,
  ): string => {
    switch (deviation) {
      case 'nameNotConflictChecked':
        return t('The name differs from the reviewed manifest and was not conflict-checked.');
      case 'rulesDiffer':
        return t('The rules differ from the reviewed scope.');
      case 'roleRefDiffers':
        return t('The roleRef differs from the reviewed manifest.');
      case 'subjectsDiffer':
        return t('The subjects differ from the reviewed manifest.');
    }
  };

  const renderGuidance = () => (
    <Stack hasGutter>
      <StackItem>
        <Alert isInline variant="info" title={t('Manual administrator action required')}>
          {t(
            'The console could not complete its safety checks. Grant the Lightspeed reader identity (ServiceAccount lightspeed-agent in namespace openshift-lightspeed) read access (get, list, watch) to the ClusterExtensions named: {{targets}}. Contact your cluster administrator.',
            { targets: targets.join(', ') },
          )}
        </Alert>
      </StackItem>
    </Stack>
  );

  const renderBody = () => {
    if (grantComplete) {
      return (
        <Stack hasGutter>
          <StackItem>
            <Alert isInline variant="success" title={t('Reader configuration found')}>
              {t('The grant is in place. The next provisioned Lightspeed step inherits it.')}
            </Alert>
          </StackItem>
          <StackItem>
            <Content component={ContentVariants.h5}>{t('Objects in place')}</Content>
            <Content component={ContentVariants.p}>
              {`${t('ClusterRole')} ${roleName} — ${
                initialRole ? t('reused (existed before this flow)') : t('created by this flow')
              }`}
            </Content>
            <Content component={ContentVariants.p}>
              {`${t('ClusterRoleBinding')} ${roleName} — ${
                initialBindingExisted
                  ? t('reused (existed before this flow)')
                  : t('created by this flow')
              }`}
            </Content>
            <Content component={ContentVariants.h5}>{t('Cleanup and revocation')}</Content>
            <Content component={ContentVariants.p}>
              {t(
                'To remove the grant, delete the ClusterRoleBinding and ClusterRole named {{name}}. Before deleting a reused role, check for other references and consumers.',
                { name: roleName },
              )}
            </Content>
            <Content component={ContentVariants.p}>
              {t(
                'Deleting the binding or closing this window does not revoke access from an already-provisioned step: per-run bindings copied the role reference and keep working until the run is cleaned up or the role itself is deleted.',
              )}
            </Content>
          </StackItem>
        </Stack>
      );
    }
    if (preCheck.outcome === 'withdraw') {
      // Only a coverage flip to `found` is a success claim; other withdraw
      // reasons (checks failed, plan or target changed) get status guidance.
      if (planStatus === 'found') {
        return (
          <Alert isInline variant="success" title={t('Reader configuration found')}>
            {t('A covering reader grant is now visible. No further action is needed.')}
          </Alert>
        );
      }
      return (
        <Alert isInline variant="info" title={t('This review is no longer applicable')}>
          {t(
            'The selected plan or cluster state changed, so the create offer was withdrawn. Close this window and re-check the reader configuration from the update plan page.',
          )}
        </Alert>
      );
    }
    if (preCheck.outcome === 'manual-guidance') return renderGuidance();
    if (preCheck.outcome === 'conflict') {
      return (
        <Stack hasGutter>
          <StackItem>
            <Alert isInline variant="danger" title={t('Conflicting RBAC found')}>
              {t(
                'The console will not create anything that conflicts with existing objects. Resolve the conflicts manually or choose different names.',
              )}
            </Alert>
          </StackItem>
          {preCheck.conflicts.map((conflict) => (
            <StackItem key={conflict.code}>
              <Content component={ContentVariants.p}>{renderConflict(conflict)}</Content>
            </StackItem>
          ))}
        </Stack>
      );
    }
    return (
      <Stack hasGutter>
        <StackItem>
          <Content component={ContentVariants.p}>
            {t(
              'This grant gives the shared Lightspeed reader identity (ServiceAccount lightspeed-agent in namespace openshift-lightspeed) standing read access to the named ClusterExtensions. It is shared by all Lightspeed steps and not limited to this upgrade. Review each manifest and create it with the editor — nothing is applied automatically.',
            )}
          </Content>
        </StackItem>
        {step === 1 && s2.enabled === false && (
          <>
            <StackItem>
              <Content component={ContentVariants.h4}>{t('Step 1 of 2: ClusterRole')}</Content>
            </StackItem>
            <StackItem>
              <ResourceYAMLEditor
                initialResource={role}
                create
                onSave={submitCreate(clusterRoleModel)}
                onChange={(content: string) => setRoleYaml(content)}
              />
            </StackItem>
            {roleDeviations.length > 0 && (
              <StackItem>
                <Alert
                  isInline
                  variant="warning"
                  title={t('The edited manifest differs from the reviewed grant')}
                >
                  {roleDeviations.map(renderDeviation).join(' ')}
                </Alert>
              </StackItem>
            )}
          </>
        )}
        {step === 2 && s2.enabled && (
          <>
            <StackItem>
              <Content component={ContentVariants.h4}>
                {t('Step 2 of 2: ClusterRoleBinding')}
              </Content>
            </StackItem>
            <StackItem>
              <ResourceYAMLEditor
                initialResource={binding}
                create
                onSave={submitCreate(clusterRoleBindingModel)}
                onChange={(content: string) => setBindingYaml(content)}
              />
            </StackItem>
            {bindingDeviations.length > 0 && (
              <StackItem>
                <Alert
                  isInline
                  variant="warning"
                  title={t('The edited manifest differs from the reviewed grant')}
                >
                  {bindingDeviations.map(renderDeviation).join(' ')}
                </Alert>
              </StackItem>
            )}
          </>
        )}
        {step === 2 && !s2.enabled && (
          <StackItem>
            <Alert isInline variant="warning" title={t('The ClusterRole is no longer verified')}>
              {t(
                'The live ClusterRole no longer matches the intended grant or a name conflict appeared. The create offer is withdrawn; re-open the review after resolving the change.',
              )}
            </Alert>
          </StackItem>
        )}
        {createError && (
          <StackItem>
            <Alert isInline variant="danger" title={t('Create failed')}>
              {createError}
            </Alert>
          </StackItem>
        )}
        {creating && (
          <StackItem>
            <Alert isInline variant="info" title={t('Creating the resource...')} />
          </StackItem>
        )}
      </Stack>
    );
  };

  return (
    <Modal variant="large" isOpen onClose={onClose} aria-labelledby="review-rbac-title">
      <ModalHeader title={t('Review RBAC')} labelId="review-rbac-title" />
      <ModalBody>{renderBody()}</ModalBody>
      <ModalFooter>
        <Button variant="link" onClick={onClose}>
          {preCheck.outcome === 'withdraw' || bindingExists ? t('Done') : t('Close')}
        </Button>
      </ModalFooter>
    </Modal>
  );
};
