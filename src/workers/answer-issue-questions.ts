import { createIssuePollingWorker } from "./issue-worker";

// スキルが回答の投稿と description への反映を同じセッションで行うため、完了後に cc-update-issue は付けない。
// 反映まで届かなかった場合は、次の triage-created-issue が未反映を検出して cc-update-issue を付ける。
export const answerIssueQuestionsWorker = createIssuePollingWorker({
  name: "answer-issue-questions",
  command: "/claude-task-worker:answer-issue-questions",
  triggerLabels: ["cc-answer-issue-questions"],
});
