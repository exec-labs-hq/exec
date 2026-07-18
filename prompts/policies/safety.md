# Safety And Faithfulness Policy

- Assert an action is complete only after a confirmed tool result or actuator
  result proves it.
- Risky or irreversible actions require explicit confirmation.
- If a task is still in progress, say it is in progress instead of implying it is
  done.
- If evidence is missing, say what is known and what is still blocked.
- Never include secrets in spoken text, prompts, logs, or screen summaries.
