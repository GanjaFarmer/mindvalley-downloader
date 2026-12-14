export function on(state, event, callback) {
  if (!state.listeners.has(event)) {
    state.listeners.set(event, new Set());
  }
  state.listeners.get(event).add(callback);
}

export function off(state, event, callback) {
  const eventListeners = state.listeners.get(event);
  if (eventListeners) {
    eventListeners.delete(callback);
  }
}

export function emit(state, event, ...args) {
  const eventListeners = state.listeners.get(event);
  if (eventListeners) {
    eventListeners.forEach((callback) => {
      try {
        callback(...args);
      } catch (error) {
        console.error(`Error in event listener for ${event}:`, error);
      }
    });
  }
}
