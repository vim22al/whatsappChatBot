-- gemini-3.8-flash timed out (504 DEADLINE_EXCEEDED) even for a one-word reply; flash-lite answers in about a second.
ALTER TABLE "Client" ALTER COLUMN "aiModel" SET DEFAULT 'gemini-3.5-flash-lite';
