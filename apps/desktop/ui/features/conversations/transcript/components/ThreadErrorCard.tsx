import { ErrorNotice } from '../../../../components/ErrorNotice.js';

/**
 * Projects turn failure copy into the Toast layer without rendering inline error chrome.
 */
export function ThreadErrorCard({ message }: { message: string }): React.JSX.Element | null {
  return <ErrorNotice title={message} />;
}
