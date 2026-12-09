import { clsx, type ClassValue } from 'clsx';
import { twMerge } from 'tailwind-merge';

/**
 * Merges class strings so a caller's utility beats the component default of the same
 * property. No design value lives here: every class still comes from the generated theme.
 */
export function cn(...inputs: ClassValue[]): string {
  return twMerge(clsx(inputs));
}
