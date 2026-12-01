export const labels: Record<string, string> = {
  OWNER: "オーナー",
  OPERATOR: "運営担当",
  VIEWER: "閲覧会員",
  ACTIVE: "利用中",
  PENDING: "承認待ち",
  REJECTED: "却下",
  SUSPENDED: "利用停止",
  LEFT: "退会",
  INCOME: "収益の受領",
  PURCHASE: "購入",
  SETTLEMENT: "立替精算",
  REVERSAL: "訂正",
  OPENING: "開始残高",
  balance: "資金残高（帳簿・予約・未精算・使用可能額）",
  monthly: "月間の収益・費用・差引",
  recent: "最近の取引概要（日付・種類・仕訳額）",
  pending: "承認待ち件数",
  "purchase.submitted": "購入申請",
  "purchase.approved": "承認成立",
  "purchase.rejected": "申請否決",
  "purchase.cancelled": "申請取消",
  "purchase.completed": "購入確定",
  "journal.posted": "収益の受領",
  "journal.reversed": "会計訂正",
  "account.reconciled": "照合不一致",
  "member.joined": "参加申請",
  "member.approve": "会員承認",
  MATCHED: "照合済み",
  REVIEWED: "確認済み",
  MISMATCH: "差異あり",
  EVIDENCE_ATTACHED: "証憑あり",
  UNVERIFIED: "未確認",
};
export const jp = (value: string) => labels[value] ?? "その他";
export const yen = (n: number) =>
  new Intl.NumberFormat("ja-JP", { style: "currency", currency: "JPY" }).format(
    n,
  );
export const localJST = () =>
  new Date(Date.now() + 32400000).toISOString().slice(0, 16);
export const instantJST = (s: string) => new Date(s + "+09:00").toISOString();
