import * as React from 'react';
import { useTranslation } from 'react-i18next';
import { Alert } from '@patternfly/react-core';
import { ReaderGrantStatus } from '../../utils/reader-rbac';
import { I18N_NAMESPACE } from '../../utils/constants';

type OlmReaderRbacBannerProps = {
  planStatus: ReaderGrantStatus;
  inventoryAdvisory: boolean;
  targets: string[];
};

export const OlmReaderRbacBanner: React.FC<OlmReaderRbacBannerProps> = ({
  planStatus,
  inventoryAdvisory,
  targets,
}) => {
  const { t } = useTranslation(I18N_NAMESPACE);

  if (planStatus === 'missing') {
    return (
      <Alert
        isInline
        variant="warning"
        title={t('Lightspeed reader configuration is missing read access to ClusterExtensions')}
      >
        {t(
          'The plan reads ClusterExtensions during the upgrade. Without the reader grant, the upgrade may fail when it tries to read a ClusterExtension. Grant the Lightspeed reader identity (ServiceAccount lightspeed-agent in namespace openshift-lightspeed) read access (get, list, watch) to the ClusterExtensions named: {{targets}}.',
          { targets: targets.join(', ') },
        )}
      </Alert>
    );
  }
  if (planStatus === 'unableToVerify') {
    return (
      <Alert isInline variant="info" title={t('Unable to verify Lightspeed reader configuration')}>
        {t(
          "The console couldn't verify whether Lightspeed can read ClusterExtensions. This upgrade may fail when it tries to read a ClusterExtension. Contact your cluster administrator if this warning persists.",
        )}
      </Alert>
    );
  }
  if (planStatus === 'notApplicable' && inventoryAdvisory) {
    return (
      <Alert isInline variant="info" title={t('ClusterExtensions detected')}>
        {t(
          'ClusterExtensions are installed on this cluster. The Lightspeed reader configuration for this update plan was not evaluated.',
        )}
      </Alert>
    );
  }
  return null;
};
