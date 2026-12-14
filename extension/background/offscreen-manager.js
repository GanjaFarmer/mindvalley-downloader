function createOffscreenManager({
  logger = console,
  idleTimeoutMs = 25000,
} = {}) {
  let offscreenCreated = false;
  let offscreenProcessingQueue = [];
  let offscreenBusy = false;
  let offscreenIdleTimer = null;

  function resetOffscreenIdleTimer() {
    if (offscreenIdleTimer) {
      clearTimeout(offscreenIdleTimer);
      offscreenIdleTimer = null;
    }
  }

  function scheduleOffscreenIdleClose(closeFn) {
    resetOffscreenIdleTimer();
    offscreenIdleTimer = setTimeout(() => {
      offscreenIdleTimer = null;
      closeFn();
    }, idleTimeoutMs);
  }

  async function createOffscreenDocument() {
    if (offscreenCreated) {
      logger?.info?.('✅ Offscreen document already exists');
      return;
    }

    logger?.info?.('📄 Creating offscreen document...');

    await new Promise(async (resolve, reject) => {
      const timeout = setTimeout(() => {
        chrome.runtime.onMessage.removeListener(listener);
        reject(new Error('Offscreen document creation timed out after 30 seconds.'));
      }, 30000);

      const listener = (message) => {
        if (message.type === 'FASTSTREAM_OFFSCREEN_READY') {
          clearTimeout(timeout);
          chrome.runtime.onMessage.removeListener(listener);
          offscreenCreated = true;
          logger?.info?.('✅ Offscreen document is ready.');
          resolve();
        } else if (message.type === 'OFFSCREEN_ERROR') {
          clearTimeout(timeout);
          chrome.runtime.onMessage.removeListener(listener);
          logger?.error?.('❌ Offscreen document failed to load:', message.error);
          reject(new Error(`Offscreen document error: ${message.error.message}`));
        }
      };

      chrome.runtime.onMessage.addListener(listener);

      try {
        await chrome.offscreen.createDocument({
          url: 'offscreen-faststream.html',
          reasons: ['WORKERS'],
          justification:
            'FastStream HLS2MP4 converter needs to run in a separate worker process.',
        });
        logger?.info?.('✅ New offscreen document created, waiting for ready signal...');
      } catch (error) {
        if (error.message && error.message.includes('Only a single offscreen')) {
          logger?.info?.('✅ Offscreen document already exists - reusing existing instance');
          offscreenCreated = true;
          clearTimeout(timeout);
          chrome.runtime.onMessage.removeListener(listener);
          resolve();
          return;
        }
        clearTimeout(timeout);
        chrome.runtime.onMessage.removeListener(listener);
        logger?.error?.('❌ Failed to create offscreen document:', error);
        reject(error);
      }
    });
  }

  async function closeOffscreenDocument() {
    resetOffscreenIdleTimer();
    if (offscreenProcessingQueue.length > 0 || offscreenBusy) {
      logger?.info?.('📄 Offscreen document has queued processing, not closing');
      return;
    }

    if (!offscreenCreated) return;

    try {
      await chrome.offscreen.closeDocument();
      offscreenCreated = false;
      logger?.info?.('✅ Offscreen document closed');
    } catch (error) {
      logger?.warn?.('⚠️ Error closing offscreen document:', error);
    }
  }

  async function queueOffscreenProcessing(processingTask) {
    return new Promise((resolve, reject) => {
      const taskWrapper = {
        task: processingTask,
        resolve,
        reject,
        timestamp: Date.now(),
      };

      resetOffscreenIdleTimer();
      offscreenProcessingQueue.push(taskWrapper);
      logger?.info?.(`📋 Queued processing task (queue length: ${offscreenProcessingQueue.length})`);

      if (!offscreenBusy) {
        processOffscreenQueue();
      }
    });
  }

  async function processOffscreenQueue() {
    if (offscreenBusy || offscreenProcessingQueue.length === 0) {
      return;
    }

    offscreenBusy = true;
    const taskWrapper = offscreenProcessingQueue.shift();
    logger?.info?.(`⚙️ Starting offscreen processing (${offscreenProcessingQueue.length} remaining)`);

    try {
      await createOffscreenDocument();
      const result = await taskWrapper.task();
      logger?.info?.('✅ Offscreen processing completed');
      taskWrapper.resolve(result);
    } catch (error) {
      logger?.error?.('❌ Offscreen processing failed:', error);
      taskWrapper.reject(error);
    } finally {
      offscreenBusy = false;

      if (offscreenProcessingQueue.length > 0) {
        logger?.info?.('🔄 Processing next queued task');
        Promise.resolve().then(() => processOffscreenQueue());
      } else {
        logger?.info?.('📄 Processing queue empty, scheduling offscreen teardown');
        scheduleOffscreenIdleClose(closeOffscreenDocument);
      }
    }
  }

  function scheduleIdleClose() {
    scheduleOffscreenIdleClose(closeOffscreenDocument);
  }

  function getState() {
    return {
      offscreenCreated,
      offscreenBusy,
      offscreenQueueLength: offscreenProcessingQueue.length,
    };
  }

  function setCreated(value) {
    offscreenCreated = Boolean(value);
  }

  return {
    createOffscreenDocument,
    closeOffscreenDocument,
    queueOffscreenProcessing,
    scheduleIdleClose,
    getState,
    setCreated,
  };
}

export { createOffscreenManager };
