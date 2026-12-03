// Application presentation state. The caller authorizes each read and decides when to refresh.
export function createReceiptView(render) {
  let selected = null, latestRead = null, closed = false;
  return {
    select(receipt) {
      if (closed || typeof receipt !== "string" || !receipt) throw new Error("invalid_job_selection");
      selected = receipt;
      latestRead = null;
      render(null);
    },
    async refresh(read) {
      if (closed || selected === null) throw new Error("no_job_selected");
      const receipt = selected, token = {};
      latestRead = token;
      let snapshot;
      try {
        snapshot = await read(receipt);
      } catch (error) {
        if (latestRead !== token) return false;
        render(null);
        throw error;
      }
      if (latestRead !== token) return false;
      if (snapshot !== null) {
        if (snapshot?.receipt !== receipt || !["queued", "running", "succeeded", "failed"].includes(snapshot.status)
          || (snapshot.status === "succeeded" ? typeof snapshot.result !== "string" : snapshot.result !== null)) {
          render(null);
          throw new Error("invalid_job_snapshot");
        }
      }
      render(snapshot);
      return true;
    },
    close() {
      if (closed) return;
      closed = true;
      latestRead = null;
      selected = null;
      render(null);
    },
  };
}
