/**
 * File: lib/utils.ts
 * Purpose: Classname merge utility combining clsx conditionals and tailwind-merge deduplication.
 * Connections:
 *   - Consumed across `components/ui/*` and `components/workspace/*`.
 * Functions:
 *   - cn: Merges Tailwind CSS classes safely without standalone `cn` package.
 */
import { clsx, type ClassValue } from "clsx";
import { twMerge } from "tailwind-merge";

export function cn(...inputs: ClassValue[]) {
  return twMerge(clsx(inputs));
}
