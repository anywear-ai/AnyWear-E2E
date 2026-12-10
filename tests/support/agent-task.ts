import {
  DescribeTasksCommand,
  ECSClient,
  ListTasksCommand,
  StopTaskCommand,
  type Task,
} from '@aws-sdk/client-ecs';
import { requireEnvironment } from './account.js';

/**
 * The agent's ECS task, read and stopped through the gate principal (#418).
 *
 * The recovery scenario (`F9`, the `stop-task` drill) kills the agent's only running task and
 * proves the run recovers without a second effect. `AnyWear-Infra`'s `beta-role-grants.ts`
 * already grants the gate principal `ecs:ListTasks` and `ecs:DescribeTasks` on
 * `task/beta-anywear/*` under the `beta-anywear` cluster condition; the one statement this
 * delivery adds there is `ecs:StopTask` under the same condition. This module is the only
 * caller of all three, and it refuses rather than guesses:
 *
 *  - a target that is not unique (no `RUNNING` task, or more than one) is a **named refusal**,
 *    because the lease owner is `agent-<commit8>` — a revision, not a task — so the scenario may
 *    not pin run ownership to a task;
 *  - a refused `ecs:StopTask` call is a **named refusal** naming the missing statement, because
 *    an ungranted principal would otherwise read as "the fault was never produced", which is a
 *    pass-by-accident;
 *  - the replacement task is required to be a different task ARN observed `RUNNING`, so a stop
 *    that killed the service without ECS replacing it is visible.
 *
 * The region is required, not defaulted: the agent runs in the deployed stage region, and an
 * ECS call against a default region would report "no task" for a live service — a misleading
 * refusal instead of the real environment fault.
 */

/** The shared Beta cluster (`AnyWearPlatformStack-beta` publishes `ecs_cluster_name`). */
export const AGENT_ECS_CLUSTER = 'beta-anywear';

/** The one agent service in the `AnyWearAgentRuntimeStack-beta` stack (`desiredCount: 1`). */
export const AGENT_ECS_SERVICE = 'beta-anywear-agent';

/** The bound on ECS converging one stop: `lastStatus` reaching `STOPPED` with the drill's reason. */
export const AGENT_TASK_STOPPED_WAIT_MS = 120_000;

/** The bound on ECS replacing the stopped task with a new `RUNNING` one. */
export const AGENT_TASK_REPLACEMENT_WAIT_MS = 180_000;

/** The bound on the two reads' own convergence: `ListTasks` is eventually consistent. */
const AGENT_TASK_READ_TIMEOUT_MS = 30_000;

/** ECS `StopTask` accepts a reason of at most 255 characters. */
const MAX_STOP_REASON_LENGTH = 255;

function messageOf(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

/** The Smithy error name of an AWS SDK failure, or `undefined` for anything else. */
function awsErrorName(error: unknown): string | undefined {
  if (typeof error !== 'object' || error === null) return undefined;
  const name = (error as { name?: unknown }).name;
  return typeof name === 'string' && name !== 'Error' ? name : undefined;
}

/** The HTTP status an AWS SDK failure carried, when it carried one. */
function awsHttpStatus(error: unknown): number | undefined {
  if (typeof error !== 'object' || error === null) return undefined;
  const metadata = (error as { $metadata?: { httpStatusCode?: unknown } }).$metadata;
  const status = metadata?.httpStatusCode;
  return typeof status === 'number' ? status : undefined;
}

/**
 * Whether a failure is the principal being refused.
 *
 * The gate principal holds no `ecs:StopTask` until the Infra statement is applied, so this is
 * the expected shape of "the grant is missing" — a named refusal, not a skip and not a pass.
 */
function isAccessRefusal(error: unknown): boolean {
  const name = awsErrorName(error);
  if (name === 'AccessDeniedException' || name === 'AccessDenied' || name === 'UnauthorizedOperation') return true;
  return awsHttpStatus(error) === 403;
}

/**
 * A failure the drill must report as raised.
 *
 * The waiting helpers rethrow this instead of restating it as their own timeout, so a refused
 * target or a missing grant keeps the words that make it actionable.
 */
export class AgentTaskRefusal extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'AgentTaskRefusal';
  }
}

/** The ECS client for the deployed stage, from the run's own region. */
export function agentEcsClient(): ECSClient {
  return new ECSClient({ region: requireEnvironment('AWS_REGION') });
}

/**
 * The drill's stop reason, which the scenario also asserts on the stopped task.
 *
 * It names the run scope the attempt belongs to, so a task stopped by this drill is
 * distinguishable from one stopped by a deployment, and the recovery scenario's evidence can be
 * read back against it.
 */
export function agentTaskStopReason(runScope: string): string {
  const reason = `beta-e2e F9 drill ${runScope}`;
  if (reason.length > MAX_STOP_REASON_LENGTH) {
    throw new AgentTaskRefusal(`The drill's stop reason is ${reason.length} characters; ECS accepts at most ${MAX_STOP_REASON_LENGTH}`);
  }
  return reason;
}

/** One task the drill observed `RUNNING` before it stopped it. */
export interface AgentTaskObservation {
  readonly taskArn: string;
  /** The instant ECS reports the task started; the observation the recovery scenario attaches. */
  readonly startedAt: string;
  readonly lastStatus: string;
}

/** One task's state, as `DescribeTasks` reports it. */
export interface AgentTaskState {
  readonly taskArn: string;
  readonly lastStatus: string | null;
  readonly desiredStatus: string | null;
  readonly startedAt: string | null;
  readonly stoppedAt: string | null;
  readonly stoppedReason: string | null;
  readonly stopCode: string | null;
}

function stateOf(task: Task): AgentTaskState {
  if (typeof task.taskArn !== 'string' || task.taskArn.length === 0) {
    throw new AgentTaskRefusal('ECS answered a task without a task ARN');
  }
  return {
    taskArn: task.taskArn,
    lastStatus: typeof task.lastStatus === 'string' ? task.lastStatus : null,
    desiredStatus: typeof task.desiredStatus === 'string' ? task.desiredStatus : null,
    startedAt: task.startedAt instanceof Date ? task.startedAt.toISOString() : null,
    stoppedAt: task.stoppedAt instanceof Date ? task.stoppedAt.toISOString() : null,
    stoppedReason: typeof task.stoppedReason === 'string' ? task.stoppedReason : null,
    stopCode: typeof task.stopCode === 'string' ? task.stopCode : null,
  };
}

/** One task ARN's `RUNNING` desired-state filter, in the agent's own service. */
async function listRunningTaskArns(client: ECSClient): Promise<string[]> {
  const answer = await client.send(new ListTasksCommand({
    cluster: AGENT_ECS_CLUSTER,
    serviceName: AGENT_ECS_SERVICE,
    desiredStatus: 'RUNNING',
  }), { requestTimeout: AGENT_TASK_READ_TIMEOUT_MS }).catch((error: unknown) => {
    throw new AgentTaskRefusal(
      `The agent task drill could not list the agent service's tasks: ecs:ListTasks on cluster ${AGENT_ECS_CLUSTER} `
      + `failed (${awsErrorName(error) ?? 'unknown error'}: ${messageOf(error)})`,
    );
  });
  const taskArns = answer.taskArns;
  if (!Array.isArray(taskArns)) {
    throw new AgentTaskRefusal('The agent task drill could not read the task list: ECS answered no taskArns array');
  }
  return taskArns.filter((arn): arn is string => typeof arn === 'string' && arn.length > 0);
}

/** One task's state, with a named failure when ECS cannot describe it. */
export async function readAgentTask(client: ECSClient, taskArn: string): Promise<AgentTaskState> {
  const answer = await client.send(new DescribeTasksCommand({
    cluster: AGENT_ECS_CLUSTER,
    tasks: [taskArn],
  }), { requestTimeout: AGENT_TASK_READ_TIMEOUT_MS }).catch((error: unknown) => {
    throw new AgentTaskRefusal(
      `The agent task drill could not describe ${taskArn}: ecs:DescribeTasks on cluster ${AGENT_ECS_CLUSTER} failed `
      + `(${awsErrorName(error) ?? 'unknown error'}: ${messageOf(error)})`,
    );
  });
  const [task] = answer.tasks ?? [];
  if (task === undefined) {
    const failure = (answer.failures ?? [])
      .map((entry) => `${entry.arn ?? 'unknown task'} (${entry.reason ?? 'no reason'})`)
      .join(', ');
    throw new AgentTaskRefusal(
      `The agent task drill could not describe ${taskArn}: ECS reported it absent (${failure === '' ? 'no failure reason' : failure})`,
    );
  }
  return stateOf(task);
}

/**
 * The one task the drill may stop, observed `RUNNING`.
 *
 * It refuses by name when the target is not unique — more than one `RUNNING` task means the
 * drill cannot say which task serves a run, and the lease owner (a commit) cannot disambiguate
 * it — and when the single listed task is not actually running yet.
 */
export async function observeRunningAgentTask(client: ECSClient): Promise<AgentTaskObservation> {
  const taskArns = await listRunningTaskArns(client);
  if (taskArns.length === 0) {
    throw new AgentTaskRefusal(
      `The agent task drill refused: ecs:ListTasks found no RUNNING task for service ${AGENT_ECS_SERVICE} `
      + `in cluster ${AGENT_ECS_CLUSTER}. The drill may not invent a target, so the scenario is red for this reason`,
    );
  }
  if (taskArns.length > 1) {
    throw new AgentTaskRefusal(
      `The agent task drill refused an ambiguous target: ${taskArns.length} RUNNING tasks were listed for service `
      + `${AGENT_ECS_SERVICE} in cluster ${AGENT_ECS_CLUSTER} ([${taskArns.join(', ')}]). The run's lease owner is a `
      + 'revision, not a task, so the drill cannot say which task serves the run and stops neither',
    );
  }
  const [taskArn] = taskArns;
  const state = await readAgentTask(client, taskArn);
  if (state.lastStatus !== 'RUNNING') {
    throw new AgentTaskRefusal(
      `The agent task drill refused ${taskArn}: ecs:ListTasks selected it as the RUNNING target, but `
      + `ecs:DescribeTasks reports lastStatus ${state.lastStatus ?? 'absent'} (desiredStatus ${state.desiredStatus ?? 'absent'})`,
    );
  }
  if (state.startedAt === null) {
    throw new AgentTaskRefusal(`The agent task drill refused ${taskArn}: the RUNNING task reports no startedAt`);
  }
  return { taskArn, startedAt: state.startedAt, lastStatus: state.lastStatus };
}

/**
 * Stop the observed task with the drill's reason.
 *
 * The reason is what proves afterwards that this drill stopped it, so the call carries it and
 * the scenario reads it back off the stopped task. A refused call is a named refusal naming the
 * missing grant: the drill may not degrade into "the fault never happened", which would let a
 * recover-not-proven run pass.
 */
export async function stopAgentTask(
  client: ECSClient,
  observation: AgentTaskObservation,
  reason: string,
): Promise<void> {
  try {
    await client.send(new StopTaskCommand({
      cluster: AGENT_ECS_CLUSTER,
      task: observation.taskArn,
      reason,
    }), { requestTimeout: AGENT_TASK_READ_TIMEOUT_MS });
  } catch (error) {
    if (isAccessRefusal(error)) {
      throw new AgentTaskRefusal(
        `The agent task drill was refused authority to stop ${observation.taskArn}: ecs:StopTask on `
        + `task/beta-anywear/* under the ${AGENT_ECS_CLUSTER} cluster condition is not held by the gate principal `
        + `(${awsErrorName(error) ?? 'AccessDenied'}). The drill cannot produce the fault, so it refuses instead of `
        + 'passing: apply the ecs:StopTask statement for beta-e2e-qualification-role with deploy-platform',
      );
    }
    throw new AgentTaskRefusal(
      `The agent task drill could not stop ${observation.taskArn} (${awsErrorName(error) ?? 'unknown error'}: ${messageOf(error)})`,
    );
  }
}

/** Wait for one stop and its reason, attached to the attempt's record. */
export interface AgentTaskWait {
  readonly timeout: number;
  readonly description: string;
  readonly intervals?: number[];
}

function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => { setTimeout(resolve, ms); });
}

/**
 * Wait until ECS reports the stopped task `STOPPED` with the drill's reason.
 *
 * The wait reports the observed state instead of throwing a bare timeout, so a task that ECS
 * stopped for another reason (a deployment, an operator) is named as such rather than read as
 * the drill's own fault.
 */
export async function waitForStoppedAgentTask(
  client: ECSClient,
  observation: AgentTaskObservation,
  reason: string,
  wait: AgentTaskWait,
): Promise<AgentTaskState> {
  const deadline = Date.now() + wait.timeout;
  const intervals = wait.intervals ?? [500, 1_000, 2_000];
  let lastState: AgentTaskState | undefined;
  let lastError: string | undefined;
  let attempt = 0;
  for (;;) {
    try {
      lastState = await readAgentTask(client, observation.taskArn);
      lastError = undefined;
      if (lastState.lastStatus === 'STOPPED') {
        const stoppedReason = lastState.stoppedReason ?? '';
        if (stoppedReason.includes(reason)) return lastState;
        throw new AgentTaskRefusal(
          `${wait.description}: ${observation.taskArn} is STOPPED but its stoppedReason does not name the drill `
          + `(${JSON.stringify(lastState.stoppedReason)}); the stop was not this drill's`,
        );
      }
    } catch (error) {
      if (error instanceof AgentTaskRefusal) throw error;
      lastError = messageOf(error);
    }
    if (Date.now() >= deadline) {
      throw new AgentTaskRefusal(
        `${wait.description}: ${observation.taskArn} did not reach STOPPED with the drill's reason within `
        + `${wait.timeout} ms (last observed lastStatus ${lastState?.lastStatus ?? 'unread'}, `
        + `stopCode ${lastState?.stopCode ?? 'unread'}`
        + `${lastError === undefined ? '' : `; the last read failed: ${lastError}`})`,
      );
    }
    await sleep(intervals[Math.min(attempt, intervals.length - 1)]);
    attempt += 1;
  }
}

/**
 * Wait until ECS runs a different task in the agent service.
 *
 * The replacement is the second half of the drill's evidence: the fault was a task death the
 * service healed from, not the service being taken out of service. More than one candidate is a
 * named refusal, exactly as the initial target was.
 */
export async function waitForReplacementAgentTask(
  client: ECSClient,
  stoppedTaskArn: string,
  wait: AgentTaskWait,
): Promise<AgentTaskState> {
  const deadline = Date.now() + wait.timeout;
  const intervals = wait.intervals ?? [1_000, 2_000, 5_000];
  let lastArns: string[] = [];
  let lastState: AgentTaskState | undefined;
  let lastError: string | undefined;
  let attempt = 0;
  for (;;) {
    try {
      lastArns = (await listRunningTaskArns(client)).filter((arn) => arn !== stoppedTaskArn);
      lastError = undefined;
      if (lastArns.length > 1) {
        throw new AgentTaskRefusal(
          `${wait.description}: ECS lists ${lastArns.length} RUNNING tasks besides the stopped one `
          + `([${lastArns.join(', ')}]), so the drill cannot name the replacement`,
        );
      }
      if (lastArns.length === 1) {
        lastState = await readAgentTask(client, lastArns[0]);
        if (lastState.lastStatus === 'RUNNING') return lastState;
      }
    } catch (error) {
      if (error instanceof AgentTaskRefusal) throw error;
      lastError = messageOf(error);
    }
    if (Date.now() >= deadline) {
      throw new AgentTaskRefusal(
        `${wait.description}: the agent service did not show a replacement RUNNING task within ${wait.timeout} ms `
        + `(last observed candidates [${lastArns.join(', ')}], lastStatus ${lastState?.lastStatus ?? 'unread'}`
        + `${lastError === undefined ? '' : `; the last read failed: ${lastError}`})`,
      );
    }
    await sleep(intervals[Math.min(attempt, intervals.length - 1)]);
    attempt += 1;
  }
}
