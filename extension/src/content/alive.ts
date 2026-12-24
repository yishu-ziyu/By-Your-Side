export function extensionAlive(): boolean {
  try {
    return !!chrome.runtime?.id;
  } catch {
    return false;
  }
}

// WHY: after the extension updates, scripts already in open pages keep running, and sendMessage then throws at once instead of returning a rejected promise, so `.catch` alone lets the error through on every scroll.
export async function tell(message: object): Promise<unknown> {
  try {
    return await chrome.runtime.sendMessage(message);
  } catch {
    return undefined;
  }
}
