import { zodOutputFormat } from "@anthropic-ai/sdk/helpers/zod";
import { z } from "zod";
import { eq } from "drizzle-orm";
import { db, schema } from "@/db";
import { anthropic } from "@/lib/settings";
import { STYLE, companyContext, humanize, strip } from "./draft";
import { checkHardRules } from "./guard";

const Out = z.object({ subject: z.string(), body: z.string() });

/** Writes a NEW e-mail (subject + body) from a short note, in the voice of the sending account's company. */
export async function composeWithAi(opts: { accountId: string; instruction: string; to?: string; subject?: string; current?: string }) {
  const [row] = await db
    .select({ account: schema.accounts, company: schema.companies })
    .from(schema.accounts)
    .leftJoin(schema.companies, eq(schema.companies.id, schema.accounts.companyId))
    .where(eq(schema.accounts.id, opts.accountId));
  if (!row) throw new Error("Account not found");
  const ai = await anthropic();
  if (!ai) throw new Error("No AI key saved. Add it in Settings.");
  const { companyBlock, knowledge } = await companyContext(row.company, row.account.isPersonal);

  const r = await ai.client.messages.parse({
    model: ai.cfg.draftModel,
    max_tokens: 8000,
    output_config: { effort: "medium", format: zodOutputFormat(Out) },
    system: [
      { type: "text", text: STYLE, cache_control: { type: "ephemeral" } },
      { type: "text", text: knowledge ? `${companyBlock}\n\nCompany documents:\n<knowledge>\n${knowledge}\n</knowledge>` : companyBlock, cache_control: { type: "ephemeral" } },
    ],
    messages: [
      {
        role: "user",
        content: `This is a NEW e-mail the owner is starting (not a reply). Write a short, specific subject line and the body.
Sending from: ${row.account.email}${opts.to ? `\nTo: ${strip(opts.to)}` : ""}${opts.subject ? `\nSubject he typed (keep it unless it is empty or unclear): ${strip(opts.subject)}` : ""}${
          opts.current?.trim() ? `\n<current_draft>\n${strip(opts.current.slice(0, 8000))}\n</current_draft>\nRewrite this draft following the note below.` : ""
        }

The owner's note: ${opts.instruction.trim()}`,
      },
    ],
  });
  if (r.stop_reason === "refusal" || !r.parsed_output) throw new Error("The AI could not write this mail. Please write it yourself.");
  const { subject, body } = r.parsed_output;
  const clean = humanize(body);
  return { subject: humanize(subject).slice(0, 200), text: clean, warnings: checkHardRules(row.company?.hardRules ?? "", clean), model: r.model };
}
