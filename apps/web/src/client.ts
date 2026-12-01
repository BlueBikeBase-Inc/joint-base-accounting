const errors: Record<string, string> = {
  INSUFFICIENT_AVAILABLE_FUNDS:
    "利用可能額が不足しています。この投票と予約は登録されていません。",
  RATE_LIMITED:
    "利用上限に達しました。時間をおいて再試行するか、拠点の管理者に確認してください。",
  INVALID_INPUT: "入力内容を確認してください。",
  MEMBERSHIP_NOT_APPROVED: "拠点の承認をお待ちください。",
  PERMISSION_DENIED: "この操作の権限がありません。",
  POLICY_UNCONFIGURED: "この拠点の運営ルールは未設定です。",
  VERSION_CONFLICT: "他の操作で更新されました。一覧を開き直してください。",
  EVIDENCE_REQUIRED: "利用できる証憑を添付してください。",
  APPROVAL_REQUIRED: "再承認が必要です。",
  INVALID_STATE_TRANSITION: "現在の状態では実行できません。",
};
export function createClient(workspace: () => string) {
  return async function api<T>(
    path: string,
    body?: unknown,
    key?: string,
    raw = false,
  ): Promise<T> {
    const headers: Record<string, string> = {
      "X-Workspace-Id": workspace(),
      "X-Group-Entry": sessionStorage.getItem("group-entry") ?? "",
    };
    if (body !== undefined) {
      headers["Idempotency-Key"] = key ?? "";
      headers["content-type"] = raw
        ? "application/octet-stream"
        : "application/json";
    }
    const response = await fetch("/api/" + path, {
      method: body === undefined ? "GET" : "POST",
      headers,
      body:
        body === undefined
          ? undefined
          : raw
            ? (body as Blob)
            : JSON.stringify(body),
    });
    if (response.ok && body === undefined && raw)
      return (await response.blob()) as T;
    const data = await response.json();
    if (!response.ok) {
      if (
        path === "me" &&
        typeof data.error?.requestId === "string" &&
        /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(
          data.error.requestId,
        )
      )
        console.info({
          event: "group_launch",
          reason: "group_home_failed",
          httpStatus: response.status,
          requestId: data.error.requestId,
        });

      const e = new Error(
        errors[data.error?.code] ??
          "処理を完了できません。入力を保持して再試行してください。",
      );
      Object.assign(e, { status: response.status });
      throw e;
    }
    return data;
  };
}
