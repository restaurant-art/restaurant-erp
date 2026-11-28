import React, { useEffect, useRef, useState } from "react";
import { cloudApiRequest } from "./cloud.js";
import { createVoidApproval, showVoidApprovalDialog } from "./void-approval.js";
import { VoidApprovalDialog } from "./void-approval-dialog.jsx";

export function useVoidApproval({ storeId, notify, training = false }) {
  const [state, setState] = useState(null);
  const notifyRef = useRef(notify);
  notifyRef.current = notify;
  const gateRef = useRef(null);
  useEffect(() => {
    const gate = createVoidApproval({ storeId, training, request: cloudApiRequest,
      onChange: setState, onError: (message) => notifyRef.current?.(message, 9000),
      onBypass: () => notifyRef.current?.("Void bill item OTP is turned off on the server. Enable it in Settings → OTP & access controls.", 7000),
    });
    gateRef.current = gate;
    setState(null);
    return () => { gate.dispose(); gateRef.current = null; };
  }, [storeId, training]);
  return { run: (...args) => gateRef.current?.run(...args), pending: Boolean(state), dialog: showVoidApprovalDialog(state)
    ? <VoidApprovalDialog state={state} onVerify={(code) => gateRef.current?.verify(code)}
      onCancel={() => gateRef.current?.cancel()} onResend={() => gateRef.current?.resend()} /> : null };
}
