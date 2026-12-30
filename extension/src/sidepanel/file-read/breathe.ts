// WHY: timers slow down to one per second in a hidden panel; a message lets clicks and painting in without that wait.
export function breathe(): Promise<void> {
  return new Promise(resolve => {
    const { port1, port2 } = new MessageChannel();
    port1.onmessage = () => { port1.close(); resolve(); };
    port2.postMessage(null);
  });
}
