export { cn } from "cn"

/** plural(1, "class", "classes") → "1 class"; plural(3, "student") → "3 students" */
export const plural = (n: number, one: string, many = `${one}s`) => `${n} ${n === 1 ? one : many}`;
