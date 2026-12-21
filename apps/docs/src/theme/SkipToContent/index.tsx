import React, {type ReactNode} from 'react';
import SkipToContent from '@theme-original/SkipToContent';
import type SkipToContentType from '@theme/SkipToContent';
import type {WrapperProps} from '@docusaurus/types';
import styles from './styles.module.css';

type Props = WrapperProps<typeof SkipToContentType>;

// Adds a link to /llms.txt right after "Skip to main content", the first
// element of every page. AI agents that read the HTML look for a pointer to
// llms.txt near the top of the body (Agent-Friendly Documentation Spec, as
// checked by AFDocs); the footer link is too far down. Like the skip link,
// it is shown only while it has keyboard focus.
export default function SkipToContentWrapper(props: Props): ReactNode {
  return (
    <>
      <SkipToContent {...props} />
      <a className={styles.llmsTxtLink} href="/llms.txt">
        Documentation index for AI agents (llms.txt)
      </a>
    </>
  );
}
