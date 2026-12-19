// Shared types for statement parsing. Pure: no DB, no "server-only" (the self-test imports these).

/** One spreadsheet / CSV cell as read from the file. */
export type Cell = string | number | Date | null;

/** Which column (0-based) holds what. -1 / undefined = not present. */
export type ColumnMap = {
  date: number;
  valueDate?: number;
  description: number;
  reference?: number;
  /** withdrawals / money out */
  debit?: number;
  /** deposits / money in */
  credit?: number;
  /** a single amount column (signed, or unsigned + `drcr`) */
  amount?: number;
  /** "Dr" / "Cr" (or Debit / Credit) marker for `amount` */
  drcr?: number;
  balance?: number;
  /** "Dr" / "Cr" marker for `balance` (Kotak: overdrawn OD / cash-credit balances are "Dr") */
  balanceDrCr?: number;
  /** payee / name column some exports have (Relay, PayPal) */
  counterparty?: number;
  /** multi-currency exports (Wise, PayPal): rows in other currencies are skipped */
  currency?: number;
  /** Completed / Failed / Cancelled… — failed rows are skipped */
  status?: number;
};

/** A statement line after parsing. Money is integer minor units; + = money in, − = money out. */
export type ParsedTxn = {
  txnDate: string; // YYYY-MM-DD
  valueDate: string | null;
  description: string;
  reference: string | null;
  amount: bigint;
  balance: bigint | null;
  counterparty: string | null;
  /** 1-based row number in the source (for messages to the owner) */
  row: number;
};
