import { DocumentReference, DocumentSnapshot, Transaction } from 'firebase-admin/firestore';

/**
 * Lock order (C4.1): a transaction takes every document it will read by a fixed path in ONE first read, so it never holds
 * users/{uid} while it waits to read a document another transaction is committing (that commit then waits on users/{uid}:
 * a lock cycle). Returns a reader that serves those snapshots and falls back to tx.get for any other path (a document whose
 * id is only known from an earlier read). Pessimistic locking: a document read here cannot change before this commit, so a
 * served snapshot equals a later tx.get of it. Transaction structure only; no value is computed here.
 * Snapshots are keyed by the REQUESTED refs (getAll answers in request order): the shared unit-test fake's snapshots carry no
 * `ref` (functions/scripts/lib/fake-firestore.mjs:8-11).
 */
export type TxRead = (ref: DocumentReference) => Promise<DocumentSnapshot>;
export async function firstRead(tx: Transaction, refs: readonly (DocumentReference | null | undefined)[]): Promise<TxRead> {
  const list = [...new Map(refs.filter((r): r is DocumentReference => !!r).map(r => [r.path, r] as const)).values()];
  const snaps = list.length ? await tx.getAll(...list) : [];
  const byPath = new Map(list.map((r, i) => [r.path, snaps[i]] as const));
  return ref => { const s = byPath.get(ref.path); return s ? Promise.resolve(s) : tx.get(ref); };
}
