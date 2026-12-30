import { readFile } from 'node:fs/promises';
import { resolve } from 'node:path';

const MAX_INSTRUCTIONS_BYTES = 64 * 1024;
const MAX_COMMENTS_IN_CONTEXT = 12;
const MAX_COMMENT_CHARS = 1200;
const MAX_ACTIONS_PER_RUN = 15;

export async function readInstructionsBundle(instructionsFilePath) {
  if (typeof instructionsFilePath !== 'string' || !instructionsFilePath.trim()) return '';
  try {
    const abs = resolve(instructionsFilePath.trim());
    const content = await readFile(abs, 'utf8');
    return content.slice(0, MAX_INSTRUCTIONS_BYTES).trim();
  } catch {
    return '';
  }
}

export function extractRuntimeSkills(config = {}) {
  const raw = config?.paperclipRuntimeSkills;
  if (!Array.isArray(raw)) return [];
  return raw
    .filter(s => s && typeof s === 'object')
    .map(s => ({
      key: String(s.key || s.name || '').trim(),
      name: String(s.runtimeName || s.name || s.key || '').trim(),
      description: typeof s.description === 'string' ? s.description.trim() : '',
      content: typeof s.content === 'string' ? s.content.slice(0, 8000).trim() : '',
    }))
    .filter(s => s.key || s.name);
}

export async function listA2ASkills(ctx) {
  const desired = extractRuntimeSkills(ctx?.config).map(s => s.key || s.name);
  return {
    adapterType: ctx?.adapterType || 'a2a_agent',
    supported: true,
    mode: 'ephemeral',
    desiredSkills: desired,
    entries: desired.map(key => ({
      key,
      runtimeName: key,
      desired: true,
      managed: true,
      state: 'configured',
      origin: 'company_managed',
      detail: 'Injected into A2A agent context and message metadata per run.',
    })),
    warnings: [],
  };
}

export async function syncA2ASkills(ctx, desiredSkills = []) {
  const keys = Array.isArray(desiredSkills) ? desiredSkills.map(String).filter(Boolean) : [];
  return {
    adapterType: ctx?.adapterType || 'a2a_agent',
    supported: true,
    mode: 'ephemeral',
    desiredSkills: keys,
    entries: keys.map(key => ({
      key,
      runtimeName: key,
      desired: true,
      managed: true,
      state: 'installed',
      origin: 'company_managed',
      detail: 'Synced for ephemeral injection into A2A runs.',
    })),
    warnings: [],
  };
}

async function safeGet(paperclipRequest, path) {
  try {
    return await paperclipRequest(path);
  } catch {
    return null;
  }
}

export function resolveActor({ userId = null, agentId = null, authorType = null, onBehalfOfUserId = null, users = [], team = [] } = {}) {
  const uid = typeof userId === 'string' && userId.trim() ? userId.trim() : null;
  const aid = typeof agentId === 'string' && agentId.trim() ? agentId.trim() : null;
  const obo = typeof onBehalfOfUserId === 'string' && onBehalfOfUserId.trim() ? onBehalfOfUserId.trim() : null;

  if (uid) {
    const u = users.find(x => x?.id === uid);
    return {
      type: 'user',
      id: uid,
      name: u?.name || null,
      ...(u?.role ? { role: u.role } : {}),
    };
  }
  if (aid) {
    const a = team.find(x => x?.id === aid);
    return {
      type: 'agent',
      id: aid,
      name: a?.name || null,
      ...(obo ? { onBehalfOfUserId: obo } : {}),
    };
  }
  if (authorType === 'system') {
    return { type: 'system', id: null, name: 'system' };
  }
  return null;
}

export function buildSourceAttribution({ issue = null, triggerComments = [], users = [], team = [] } = {}) {
  if (!issue && (!Array.isArray(triggerComments) || triggerComments.length === 0)) return null;
  const issueCreator = issue
    ? resolveActor({
        userId: issue.createdByUserId,
        agentId: issue.createdByAgentId,
        users,
        team,
      })
    : null;
  const commentEntries = Array.isArray(triggerComments)
    ? triggerComments.filter(Boolean).map(c => ({
        comment_id: c.id || null,
        author: resolveActor({
          userId: c.authorUserId,
          agentId: c.authorAgentId,
          authorType: c.authorType,
          onBehalfOfUserId: c.onBehalfOfUserId,
          users,
          team,
        }),
      }))
    : [];
  const primaryComment = commentEntries.at(-1) || null;
  return {
    issue: issue?.identifier || issue?.id || null,
    issue_id: issue?.id || null,
    issue_title: issue?.title || null,
    issue_creator: issueCreator,
    ...(primaryComment
      ? {
          comment_id: primaryComment.comment_id,
          comment_author: primaryComment.author,
        }
      : {}),
    ...(commentEntries.length > 1 ? { comment_authors: commentEntries } : {}),
  };
}

export async function gatherPaperclipContext({
  paperclipRequest,
  companyId,
  agentId,
  issue,
  comments,
  includeCompanyContext = true,
}) {
  const ctx = {
    issue: issue || null,
    comments: Array.isArray(comments) ? comments : [],
    documents: [],
    workProducts: [],
    team: [],
    users: [],
    projects: [],
    goals: [],
    assignedIssues: [],
  };

  const tasks = [];
  if (issue?.id) {
    tasks.push(
      safeGet(paperclipRequest, `/issues/${issue.id}/documents`).then(d => {
        if (Array.isArray(d)) ctx.documents = d;
      }),
      safeGet(paperclipRequest, `/issues/${issue.id}/work-products`).then(wp => {
        if (Array.isArray(wp)) ctx.workProducts = wp;
      }),
    );
  }

  if (companyId) {
    tasks.push(
      safeGet(paperclipRequest, `/companies/${companyId}/user-directory`).then(res => {
        const list = Array.isArray(res?.users) ? res.users : Array.isArray(res) ? res : null;
        if (list) {
          ctx.users = list
            .map(entry => {
              const u = entry?.user || entry;
              const id = u?.id || entry?.principalId;
              if (!id) return null;
              return {
                id: String(id),
                name: typeof u?.name === 'string' && u.name.trim() ? u.name.trim() : null,
                role: typeof entry?.membershipRole === 'string' ? entry.membershipRole : null,
              };
            })
            .filter(Boolean);
        }
      }),
    );
  }

  if (includeCompanyContext && companyId) {
    tasks.push(
      safeGet(paperclipRequest, `/companies/${companyId}/agents`).then(a => {
        if (Array.isArray(a)) ctx.team = a;
      }),
      safeGet(paperclipRequest, `/companies/${companyId}/projects`).then(p => {
        if (Array.isArray(p)) ctx.projects = p;
      }),
      safeGet(paperclipRequest, `/companies/${companyId}/goals`).then(g => {
        if (Array.isArray(g)) ctx.goals = g;
      }),
    );
    if (!issue?.id && agentId) {
      tasks.push(
        safeGet(paperclipRequest, `/companies/${companyId}/issues?assigneeAgentId=${encodeURIComponent(agentId)}`).then(list => {
          if (Array.isArray(list)) {
            ctx.assignedIssues = list.filter(i => !['done', 'cancelled'].includes(i?.status)).slice(0, 20);
          }
        }),
      );
    }
  }

  await Promise.all(tasks);
  return ctx;
}

export function buildPaperclipMetadata({
  config,
  ctx,
  enriched,
  skills,
  attribution = null,
}) {
  const meta = {
    source: 'paperclip',
    accessMode: config.paperclipAccessMode,
    runId: ctx.runId || null,
    companyId: ctx.agent?.companyId || null,
    agentId: ctx.agent?.id || null,
    agentName: ctx.agent?.name || null,
    wakeReason: ctx.context?.wakeReason || 'manual',
    ...(attribution ? { attribution } : {}),
    issue: enriched.issue
      ? {
          id: enriched.issue.id,
          identifier: enriched.issue.identifier || null,
          title: enriched.issue.title || null,
          status: enriched.issue.status || null,
          priority: enriched.issue.priority || null,
          parentId: enriched.issue.parentId || null,
          projectId: enriched.issue.projectId || null,
          goalId: enriched.issue.goalId || null,
          createdByUserId: enriched.issue.createdByUserId || null,
          createdByAgentId: enriched.issue.createdByAgentId || null,
        }
      : null,
    team: enriched.team.map(a => ({ id: a.id, name: a.name, role: a.role, status: a.status })),
    skills: skills.map(s => ({ key: s.key, name: s.name })),
  };

  if (config.paperclipAccessMode === 'full_api') {
    const mcpServers = typeof ctx.runtimeMcp?.getServers === 'function' ? ctx.runtimeMcp.getServers() : [];
    meta.api = {
      baseUrl: config.paperclipApiUrl,
      authToken: ctx.authToken || null,
      headers: {
        Authorization: ctx.authToken ? `Bearer ${ctx.authToken}` : undefined,
        'X-Paperclip-Run-Id': ctx.runId || undefined,
      },
    };
    if (mcpServers.length > 0) {
      meta.runtimeMcp = mcpServers;
    }
    if (ctx.runtimeTools) {
      meta.runtimeTools = ctx.runtimeTools;
    }
  }

  return meta;
}

export function formatContextBlock({
  config,
  ctx,
  enriched,
  instructionsBundle,
  skills,
  hasExistingContext,
  attribution = null,
}) {
  const sections = [];

  if (attribution) {
    sections.push(`## Source Attribution (Paperclip)\n\`\`\`json\n${JSON.stringify(attribution, null, 2)}\n\`\`\``);
  }

  if (!hasExistingContext && instructionsBundle) {
    sections.push(`## Agent Instructions (AGENTS.md)\n${instructionsBundle}`);
  }
  if (!hasExistingContext && config.instructions) {
    sections.push(`## Role Instructions\n${config.instructions}`);
  }
  if (!hasExistingContext && skills.length > 0) {
    const skillText = skills
      .map(s => `- **${s.name || s.key}**${s.description ? `: ${s.description}` : ''}${s.content ? `\n${s.content}` : ''}`)
      .join('\n');
    sections.push(`## Assigned Paperclip Skills\n${skillText}`);
  }

  if (enriched.issue && !hasExistingContext) {
    const i = enriched.issue;
    const metaLines = [
      i.identifier ? `- Identifier: ${i.identifier}` : null,
      `- Issue ID: ${i.id}`,
      i.title ? `- Title: ${i.title}` : null,
      i.status ? `- Status: ${i.status}` : null,
      i.priority ? `- Priority: ${i.priority}` : null,
      i.projectId ? `- Project ID: ${i.projectId}` : null,
      i.goalId ? `- Goal ID: ${i.goalId}` : null,
      i.parentId ? `- Parent Issue ID: ${i.parentId}` : null,
    ].filter(Boolean);
    sections.push(`## Paperclip Issue\n${metaLines.join('\n')}`);

    if (enriched.documents.length > 0) {
      const docLines = enriched.documents.slice(0, 10).map(d => `- \`${d.key}\`: ${d.title || d.key} (rev ${d.latestRevisionNumber ?? 1})`);
      sections.push(`## Attached Issue Documents\n${docLines.join('\n')}`);
    }
    if (enriched.workProducts.length > 0) {
      const wpLines = enriched.workProducts.slice(0, 10).map(w => `- [${w.type || 'artifact'}] ${w.title || w.id}${w.url ? ` (${w.url})` : ''}`);
      sections.push(`## Issue Work Products\n${wpLines.join('\n')}`);
    }
  }

  if (enriched.comments.length > 0 && !hasExistingContext) {
    const recent = enriched.comments.slice(-MAX_COMMENTS_IN_CONTEXT);
    const formatted = recent.map(c => {
      const actor = resolveActor({
        userId: c.authorUserId,
        agentId: c.authorAgentId,
        authorType: c.authorType,
        onBehalfOfUserId: c.onBehalfOfUserId,
        users: enriched.users || [],
        team: enriched.team || [],
      });
      let author = 'User';
      if (actor?.type === 'agent') {
        author = `Agent:${actor.name || actor.id} (id:${actor.id})`;
      } else if (actor?.type === 'user') {
        author = `User:${actor.name || actor.id} (id:${actor.id})`;
      } else if (actor?.type === 'system') {
        author = 'System';
      }
      const body = String(c.body || '').replace(/<!--\s*a2a-run:[^>]+-->/g, '').trim().slice(0, MAX_COMMENT_CHARS);
      return `- [${author}] ${body}`;
    });
    sections.push(`## Recent Issue Discussion\n${formatted.join('\n')}`);
  }

  if (!enriched.issue && enriched.assignedIssues.length > 0) {
    const list = enriched.assignedIssues.map(
      i => `- ${i.identifier || i.id} [${i.status}/${i.priority || 'normal'}]: ${i.title || '(untitled)'}`,
    );
    sections.push(`## Your Open Paperclip Queue\n${list.join('\n')}`);
  }

  if (!hasExistingContext && config.paperclipAccessMode !== 'text_only') {
    if (enriched.team.length > 0) {
      const teamLines = enriched.team.slice(0, 25).map(a => `- ${a.name} (id: ${a.id}, role: ${a.role || 'member'}, status: ${a.status || '?'})`);
      sections.push(`## Paperclip Company Team\n${teamLines.join('\n')}`);
    }
    if (enriched.projects.length > 0) {
      const projLines = enriched.projects.slice(0, 15).map(p => `- ${p.name} (id: ${p.id}, status: ${p.status || '?'})`);
      sections.push(`## Active Projects\n${projLines.join('\n')}`);
    }
    if (enriched.goals.length > 0) {
      const goalLines = enriched.goals.slice(0, 15).map(g => `- ${g.title || g.name} (id: ${g.id}, status: ${g.status || '?'})`);
      sections.push(`## Company Goals\n${goalLines.join('\n')}`);
    }

    sections.push([
      '## Paperclip Actions Protocol',
      'To execute Paperclip actions (update status/priority/assignee, create subtasks, write issue documents, add work products, comment on other issues, or request board approval), include a fenced JSON block labeled `paperclip-actions` (triple backticks + `paperclip-actions`) at the end of your reply. It will be executed automatically and stripped from the public comment. Supported action objects in the JSON array:',
      '- `{"action":"update_issue","status":"in_review|done|blocked|in_progress","priority":"low|medium|high|critical","assignee":"AgentNameOrId"}`',
      '- `{"action":"create_subtask","title":"...","description":"...","assignee":"AgentNameOrId"}` (or `"create_issue"`)',
      '- `{"action":"upsert_document","key":"plan","title":"Implementation Plan","body":"# Markdown..."}`',
      '- `{"action":"create_work_product","title":"Deliverable","type":"document","url":"https://..."}`',
      '- `{"action":"comment_issue","issueId":"<uuid>","body":"..."}`',
      '- `{"action":"request_approval","type":"generic","title":"...","payload":{}}`',
      'Only include a `paperclip-actions` block when you actually want to perform actions beyond posting your reply comment.',
    ].join('\n'));

    if (config.paperclipAccessMode === 'full_api' && ctx.authToken) {
      const mcpServers = typeof ctx.runtimeMcp?.getServers === 'function' ? ctx.runtimeMcp.getServers() : [];
      const apiLines = [
        '## Live Paperclip API Access (full_api mode)',
        `You have direct run-scoped Paperclip REST API access during this run:`,
        `- Base URL: \`${config.paperclipApiUrl}\``,
        `- Headers: \`Authorization: Bearer ${ctx.authToken}\` and \`X-Paperclip-Run-Id: ${ctx.runId || ''}\``,
        `- Company ID: \`${ctx.agent?.companyId || ''}\`, Agent ID: \`${ctx.agent?.id || ''}\``,
        '- Key endpoints: `GET/POST /companies/{companyId}/issues`, `GET/PATCH /issues/{id}`, `POST /issues/{id}/comments`, `PUT /issues/{id}/documents/{key}`, `POST /issues/{id}/work-products`, `GET /companies/{companyId}/agents`, `GET /companies/{companyId}/projects`, `GET /companies/{companyId}/goals`, `POST /companies/{companyId}/approvals`, `GET /companies/{companyId}/search?q=...`.',
      ];
      if (mcpServers.length > 0) {
        apiLines.push(`- Runtime MCP servers: ${mcpServers.map(s => `${s.name} (${s.url})`).join(', ')}`);
      }
      sections.push(apiLines.join('\n'));
    }
  }

  return sections.join('\n\n');
}

export function extractPaperclipActions(rawText, rawA2AResult) {
  const actions = [];
  let cleanedText = String(rawText || '');

  // 1. Check fenced ```paperclip-actions ... ``` blocks in text
  const fenceRe = /```paperclip-actions\s*\n([\s\S]*?)```/gi;
  cleanedText = cleanedText.replace(fenceRe, (_match, jsonBody) => {
    try {
      const parsed = JSON.parse(jsonBody.trim());
      if (Array.isArray(parsed)) actions.push(...parsed);
      else if (parsed && typeof parsed === 'object') actions.push(parsed);
    } catch {
      // malformed JSON block — leave stripped or ignore safely
    }
    return '';
  }).trim();

  // 2. Check A2A DataParts (v0.3 kind === 'data' or v1.0 kind-less { data: ... }) for { paperclipActions: [...] }
  const collectParts = (parts) => {
    if (!Array.isArray(parts)) return;
    for (const part of parts) {
      const kind = part?.kind ?? part?.type;
      if ((kind === 'data' || kind === undefined) && part?.data && typeof part.data === 'object') {
        const list = part.data.paperclipActions || part.data.actions;
        if (Array.isArray(list)) actions.push(...list);
      }
    }
  };
  if (Array.isArray(rawA2AResult?.artifacts)) {
    for (const art of rawA2AResult.artifacts) collectParts(art?.parts);
  }
  collectParts(rawA2AResult?.status?.message?.parts);
  collectParts(rawA2AResult?.parts);

  return {
    cleanedText,
    actions: actions.filter(a => a && typeof a === 'object' && typeof a.action === 'string').slice(0, MAX_ACTIONS_PER_RUN),
  };
}

function resolveAgentId(spec, team = []) {
  if (typeof spec !== 'string' || !spec.trim()) return undefined;
  const q = spec.trim();
  if (/^[0-9a-f]{8}-(?:[0-9a-f]{4}-){3}[0-9a-f]{12}$/i.test(q)) return q;
  const match = team.find(a => (a?.name || '').toLowerCase() === q.toLowerCase());
  return match?.id;
}

export async function executePaperclipActions({
  actions,
  paperclipRequest,
  companyId,
  agentId,
  currentIssue,
  team = [],
  onActionLog = null,
}) {
  const results = [];
  let explicitStatusUpdated = false;

  for (let idx = 0; idx < actions.length; idx++) {
    const act = actions[idx];
    const callId = `pc-act-${idx + 1}`;
    const name = act.action.trim().toLowerCase();
    await onActionLog?.({ phase: 'call', callId, name, input: act });

    try {
      let out = null;

      if (name === 'update_issue' || name === 'reassign_issue') {
        const targetIssueId = act.issueId || currentIssue?.id;
        if (!targetIssueId) throw new Error('issueId is required');
        const payload = {};
        if (typeof act.status === 'string' && act.status.trim()) {
          payload.status = act.status.trim();
          if (targetIssueId === currentIssue?.id) explicitStatusUpdated = true;
        }
        if (typeof act.priority === 'string' && act.priority.trim()) payload.priority = act.priority.trim();
        if (typeof act.title === 'string' && act.title.trim()) payload.title = act.title.trim();
        if (typeof act.description === 'string') payload.description = act.description;
        if (Array.isArray(act.labelIds)) payload.labelIds = act.labelIds;
        const assigneeSpec = act.assigneeAgentId ?? act.assignee;
        if (assigneeSpec === null) {
          payload.assigneeAgentId = null;
        } else if (assigneeSpec) {
          const resolved = resolveAgentId(assigneeSpec, team);
          if (!resolved) throw new Error(`Unknown assignee "${assigneeSpec}"`);
          payload.assigneeAgentId = resolved;
        }
        out = await paperclipRequest(`/issues/${targetIssueId}`, payload, 'PATCH');
      } else if (name === 'create_subtask' || name === 'create_issue') {
        if (!companyId) throw new Error('companyId is unavailable');
        if (typeof act.title !== 'string' || !act.title.trim()) throw new Error('title is required');
        const assigneeId = resolveAgentId(act.assigneeAgentId ?? act.assignee, team);
        const payload = {
          title: act.title.trim(),
          description: typeof act.description === 'string' ? act.description : '',
          status: typeof act.status === 'string' ? act.status : 'todo',
          ...(typeof act.priority === 'string' ? { priority: act.priority } : {}),
          ...(assigneeId ? { assigneeAgentId: assigneeId } : {}),
          ...(name === 'create_subtask' && currentIssue?.id ? { parentId: currentIssue.id } : act.parentId ? { parentId: act.parentId } : {}),
          ...(act.projectId || currentIssue?.projectId ? { projectId: act.projectId || currentIssue.projectId } : {}),
          ...(act.goalId || currentIssue?.goalId ? { goalId: act.goalId || currentIssue.goalId } : {}),
        };
        out = await paperclipRequest(`/companies/${companyId}/issues`, payload, 'POST');
      } else if (name === 'comment_issue') {
        const targetIssueId = act.issueId || currentIssue?.id;
        if (!targetIssueId) throw new Error('issueId is required');
        if (typeof act.body !== 'string' || !act.body.trim()) throw new Error('body is required');
        out = await paperclipRequest(`/issues/${targetIssueId}/comments`, { body: act.body.trim() }, 'POST');
      } else if (name === 'upsert_document') {
        const targetIssueId = act.issueId || currentIssue?.id;
        const key = typeof act.key === 'string' ? act.key.trim().replace(/[^a-zA-Z0-9._-]/g, '-') : '';
        if (!targetIssueId || !key) throw new Error('issueId and document key are required');
        if (typeof act.body !== 'string') throw new Error('document body is required');
        out = await paperclipRequest(
          `/issues/${targetIssueId}/documents/${encodeURIComponent(key)}`,
          {
            title: typeof act.title === 'string' && act.title.trim() ? act.title.trim() : key,
            format: act.format || 'markdown',
            body: act.body,
            ...(act.changeSummary ? { changeSummary: act.changeSummary } : {}),
          },
          'PUT',
        );
      } else if (name === 'create_work_product') {
        const targetIssueId = act.issueId || currentIssue?.id;
        if (!targetIssueId) throw new Error('issueId is required');
        out = await paperclipRequest(
          `/issues/${targetIssueId}/work-products`,
          {
            type: act.type || 'document',
            provider: act.provider || 'a2a_agent',
            title: act.title || 'A2A Deliverable',
            ...(act.summary ? { summary: act.summary } : {}),
            ...(act.url ? { url: act.url } : {}),
            ...(act.externalId ? { externalId: act.externalId } : {}),
            ...(act.status ? { status: act.status } : {}),
            ...(act.metadata && typeof act.metadata === 'object' ? { metadata: act.metadata } : {}),
          },
          'POST',
        );
      } else if (name === 'request_approval') {
        if (!companyId) throw new Error('companyId is unavailable');
        const approval = await paperclipRequest(
          `/companies/${companyId}/approvals`,
          {
            type: act.type || 'generic',
            requestedByAgentId: agentId || undefined,
            payload: {
              title: act.title || 'Agent approval request',
              ...(act.payload && typeof act.payload === 'object' ? act.payload : {}),
            },
          },
          'POST',
        );
        const targetIssueId = act.issueId || currentIssue?.id;
        if (targetIssueId && approval?.id) {
          try {
            await paperclipRequest(`/issues/${targetIssueId}/approvals`, { approvalId: approval.id }, 'POST');
          } catch {
            // linking is best-effort
          }
        }
        out = approval;
      } else if (name === 'checkout_issue') {
        const targetIssueId = act.issueId || currentIssue?.id;
        if (!targetIssueId || !agentId) throw new Error('issueId and agentId are required');
        out = await paperclipRequest(`/issues/${targetIssueId}/checkout`, {
          agentId,
          expectedStatuses: Array.isArray(act.expectedStatuses) ? act.expectedStatuses : ['todo', 'in_progress'],
        }, 'POST');
      } else if (name === 'release_issue') {
        const targetIssueId = act.issueId || currentIssue?.id;
        if (!targetIssueId) throw new Error('issueId is required');
        out = await paperclipRequest(`/issues/${targetIssueId}/release`, {}, 'POST');
      } else {
        throw new Error(`Unsupported Paperclip action "${act.action}"`);
      }

      const summary = {
        action: name,
        ok: true,
        id: out?.id || out?.key || null,
        identifier: out?.identifier || null,
      };
      results.push(summary);
      await onActionLog?.({ phase: 'result', callId, name, ok: true, output: summary });
    } catch (err) {
      const message = err instanceof Error ? err.message : String(err);
      const summary = { action: name, ok: false, error: message };
      results.push(summary);
      await onActionLog?.({ phase: 'result', callId, name, ok: false, error: message });
    }
  }

  return { results, explicitStatusUpdated };
}

export function extractUsageAndCost(rawA2AResult) {
  const meta = rawA2AResult?.metadata || rawA2AResult?.status?.message?.metadata;
  if (!meta || typeof meta !== 'object') return null;
  const u = meta.usage || meta.tokenUsage || meta.tokens;
  const inputTokens = Number(u?.inputTokens ?? u?.input_tokens ?? u?.prompt_tokens ?? NaN);
  const outputTokens = Number(u?.outputTokens ?? u?.output_tokens ?? u?.completion_tokens ?? NaN);
  const cachedInputTokens = Number(u?.cachedInputTokens ?? u?.cached_input_tokens ?? NaN);
  const costUsd = Number(meta.costUsd ?? meta.cost_usd ?? u?.costUsd ?? u?.cost_usd ?? NaN);

  const hasUsage = Number.isFinite(inputTokens) && Number.isFinite(outputTokens);
  const hasCost = Number.isFinite(costUsd);
  if (!hasUsage && !hasCost) return null;

  return {
    ...(hasUsage
      ? {
          usage: {
            inputTokens,
            outputTokens,
            ...(Number.isFinite(cachedInputTokens) ? { cachedInputTokens } : {}),
          },
          usageBasis: 'per_run',
        }
      : {}),
    ...(hasCost ? { costUsd, costStatus: 'reported' } : {}),
    ...(typeof meta.model === 'string' ? { model: meta.model } : {}),
    ...(typeof meta.provider === 'string' ? { provider: meta.provider } : {}),
  };
}
