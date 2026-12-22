declare module 'node:sqlite' {
  export class DatabaseSync {
    constructor(location: string)
    exec(sql: string): void
    prepare(sql: string): {
      all(...params: unknown[]): Record<string, unknown>[]
      run(...params: unknown[]): { changes: number; lastInsertRowid: number | bigint }
    }
  }
}
