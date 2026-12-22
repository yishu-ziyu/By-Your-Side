export function forJob<T extends object>(job: string, options: T): T & { job: string } {
  return { ...options, job };
}
