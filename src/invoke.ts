import { invoke as call, type InvokeArgs, type InvokeOptions } from '@tauri-apps/api/core'
import { commandFailed } from './problemLog'

// Asks the app's Rust side to run a command. Always this one, never Tauri's own (tests/problemLog.test.ts
// checks): a refusal is often only a few words ("os error 5"), and the problem log then says which command.
export async function invoke<T>(command: string, args?: InvokeArgs, options?: InvokeOptions): Promise<T> {
  const started = performance.now()
  try {
    return await call<T>(command, args, options)
  } catch (reason) {
    commandFailed(command, reason, started)
    throw reason
  }
}
