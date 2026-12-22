export const frameworks = [
  { value: "vite", label: "Vite", hint: "fast dev server", priority: 20 },
  { value: "node", label: "Node.js", hint: "runtime default", priority: 10 },
  { value: "deno", label: "Deno", hint: "TypeScript native", priority: 30 },
] as const;

export const environments = [
  { value: "production", label: "Production", priority: 20 },
  { value: "staging", label: "Staging", hint: "safe default", priority: 10 },
] as const;
