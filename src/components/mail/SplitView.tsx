import type { ReactNode } from "react";
import { KeepScroll } from "./KeepScroll";

/**
 * Apple Mail-style layout while a mail is open, on wide screens (lg and up): the list on the left,
 * the open mail on the right. The inbox itself stays a full-width list until a mail is opened.
 * Phones and tablets show only the open mail (Back returns to the list).
 */
export function SplitView({ list, detail, listKey, aside }: { list: ReactNode; detail: ReactNode; listKey: string; /** an extra column left of the list on very wide screens (Clean up: the senders) */ aside?: ReactNode }) {
  return (
    <div className="lg:flex lg:h-[calc(100dvh-16px)]">
      {aside}
      <KeepScroll
        id={listKey}
        className="hidden lg:block lg:w-[340px] lg:shrink-0 lg:overflow-y-auto lg:overscroll-contain lg:border-r lg:border-line xl:w-[400px]"
      >
        {list}
      </KeepScroll>
      <div className="min-w-0 lg:flex-1 lg:overflow-y-auto lg:overscroll-contain" data-split-detail="">
        {detail}
      </div>
    </div>
  );
}
