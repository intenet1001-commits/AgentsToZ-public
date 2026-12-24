/**
 * The page the phone's 기록 › 내가 한 말 reads: three rows (api-server.ts `said.list`/`said.read`). Host envelopes
 * (src/whatISaidHostEnvelope.ts) are stored but never listed, so a page cut to three rows before hiding them came back
 * short, and a run of background-task notifications on top left 「이 범위에서 찾은 발언이 없습니다」 above words that waited
 * on the next page.
 *
 * Each read therefore asks the shared library to look at `MOBILE_WHAT_I_SAID_SCAN_ROWS` rows for the rows it still needs:
 * the host drops hidden rows before it cuts the page and puts the cursor at the last row it took
 * (api-server.ts `listRemoteWhatISaid`), so one envelope among the newest rows costs no second round trip. (Reading on
 * from a three-row page instead made the phone's search 1.25 s slower in the median, iPhone QA 2726 R3: every extra read
 * is a full cloud request.) Only a longer run of hidden rows than one read looks at still leaves a short page; that page
 * reads on from its own cursor, asking only for the rows still missing, at most `MOBILE_WHAT_I_SAID_PAGE_READS` reads in
 * all. The cursor returned is the last read's, so nothing is skipped or repeated; a later read that fails or answers
 * from another source ends the page where the earlier read stopped. `said.read` assembles the same page from the same
 * cursor to find its row. A local page already fills itself (it skips hidden rows while it scans) and is returned as read.
 */
export const MOBILE_WHAT_I_SAID_PAGE_ROWS = 3;
export const MOBILE_WHAT_I_SAID_PAGE_READS = 4;
/** Rows one cloud read looks at for the phone's three: room for nine hidden rows in the same request (the cloud's cap is 100). */
export const MOBILE_WHAT_I_SAID_SCAN_ROWS = 12;

export interface MobileWhatISaidListedPage<Item> {
  items: Item[];
  hasMore: boolean;
  nextBeforeSeq: string | null;
  source: string;
  scan?: { complete?: boolean } | null;
}

export async function readMobileWhatISaidPage<Page extends MobileWhatISaidListedPage<unknown>>(
  list: (input: { beforeSeq: unknown; limit: number; scanRows: number }) => Promise<Page>,
  beforeSeq: unknown,
): Promise<{ first: Page; items: Page['items']; hasMore: boolean; nextBeforeSeq: string | null; scanComplete: boolean }> {
  const first = await list({ beforeSeq, limit: MOBILE_WHAT_I_SAID_PAGE_ROWS, scanRows: MOBILE_WHAT_I_SAID_SCAN_ROWS });
  const items: Page['items'] = [...first.items];
  let last: Page = first;
  let scanComplete = first.scan?.complete ?? true;
  for (let read = 1; first.source === 'supabase' && read < MOBILE_WHAT_I_SAID_PAGE_READS
    && items.length < MOBILE_WHAT_I_SAID_PAGE_ROWS && last.hasMore && last.nextBeforeSeq; read++) {
    let next: Page;
    try {
      next = await list({ beforeSeq: last.nextBeforeSeq, limit: MOBILE_WHAT_I_SAID_PAGE_ROWS - items.length, scanRows: MOBILE_WHAT_I_SAID_SCAN_ROWS });
    } catch {
      break;
    }
    if (next.source !== first.source) break;
    // Never cut what a read returned: its cursor is past every row it sent.
    items.push(...next.items);
    scanComplete = scanComplete && (next.scan?.complete ?? true);
    last = next;
  }
  return { first, items, hasMore: last.hasMore, nextBeforeSeq: last.nextBeforeSeq, scanComplete };
}
