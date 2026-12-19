"use client";

import { useSyncExternalStore } from "react";

/** Multi-select: the conversations ticked in the list (thread ids). */
let selected = new Set<string>();
let version = 0;
const listeners = new Set<() => void>();
const emit = () => {
  version++;
  listeners.forEach((l) => l());
};
const subscribe = (l: () => void) => {
  listeners.add(l);
  return () => listeners.delete(l);
};

export function toggleSelect(id: string) {
  selected = new Set(selected);
  if (selected.has(id)) selected.delete(id);
  else selected.add(id);
  emit();
}
export function selectMany(ids: string[]) {
  selected = new Set([...selected, ...ids]);
  emit();
}
export function clearSelection() {
  if (!selected.size) return;
  selected = new Set();
  emit();
}
export const selectedIds = () => [...selected];
export const selectionCount = () => selected.size;

export function useIsSelected(id: string) {
  useSyncExternalStore(subscribe, () => version, () => 0);
  return selected.has(id);
}
export function useSelectionCount() {
  useSyncExternalStore(subscribe, () => version, () => 0);
  return selected.size;
}
