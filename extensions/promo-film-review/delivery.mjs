export function reviewMessage(submission, previewName = 'promo film') {
  const items = submission.items.map((item, index) => {
    const sceneTime = Number.isFinite(item.sceneTime) ? `${item.sceneTime.toFixed(2)}s` : 'not available';
    const lines = [
      `${index + 1}. ${item.type === 'caption' ? 'Caption edit' : 'Comment'} (${item.id})`,
      `   Cut time: ${item.time.toFixed(2)}s; frame: ${item.frame}; scene: ${item.scene}; scene time: ${sceneTime}`,
      `   Old text: ${JSON.stringify(item.oldText)}`,
      `   New text: ${JSON.stringify(item.newText)}`,
    ];
    if (item.type === 'caption') lines.push(`   Caption ID: ${item.captionId}`);
    return lines.join('\n');
  });
  return [
    `The reviewer submitted feedback for "${previewName}" from the promo-film viewer. Please address each item in the current film project.`,
    `Submission ID: ${submission.id}. This ID is a delivery deduplication key; do not process it twice.`,
    '',
    ...items,
  ].join('\n');
}

async function requestJson(fetchImpl, url, options) {
  const response = await fetchImpl(url, {
    ...options,
    headers: { ...(options?.headers || {}), accept: 'application/json' },
    signal: AbortSignal.timeout(6000),
  });
  let data;
  try { data = await response.json(); }
  catch { data = {}; }
  return { response, data };
}

async function postJson(fetchImpl, url, value) {
  return requestJson(fetchImpl, url, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify(value),
  });
}

export async function processReviewQueue({ previewUrl, reviewer, send, fetchImpl = fetch, report = () => {} }) {
  const queueUrl = new URL(`review/queue?reviewer=${encodeURIComponent(reviewer)}`, previewUrl);
  const { response: queueResponse, data: queue } = await requestJson(fetchImpl, queueUrl);
  if (!queueResponse.ok) throw new Error(queue.error || `The preview answered ${queueResponse.status}.`);
  if (!Array.isArray(queue.submissions)) throw new Error('The preview returned an invalid review queue.');

  let sent = 0;
  for (const queued of queue.submissions) {
    const claimUrl = new URL('review/claim', previewUrl);
    const { response: claimResponse, data: claim } = await postJson(fetchImpl, claimUrl, {
      reviewer,
      submissionId: queued.id,
    });
    if (claimResponse.status === 409) continue;
    if (!claimResponse.ok || claim.claimed !== true || !claim.submission) {
      throw new Error(claim.error || `The preview could not claim submission ${queued.id}.`);
    }

    let receipt;
    try {
      receipt = await send({ prompt: reviewMessage(claim.submission, queue.name || 'promo film') });
    } catch (error) {
      const failureUrl = new URL('review/fail', previewUrl);
      try {
        const { response: failureResponse, data: failure } = await postJson(fetchImpl, failureUrl, {
          reviewer,
          submissionId: claim.submission.id,
          error: String(error?.message || error).slice(0, 1000),
        });
        if (!failureResponse.ok) throw new Error(failure.error || `The preview answered ${failureResponse.status}.`);
        report(`Delivery was not confirmed for submission ${claim.submission.id}; it remains saved and will not be sent again automatically.`);
      } catch (recordError) {
        report(`Submission ${claim.submission.id} remains saved in the sending state because its failure receipt could not be recorded: ${recordError?.message || recordError}`);
      }
      continue;
    }

    if (typeof receipt !== 'string' || !receipt) {
      report(`Submission ${claim.submission.id} has no delivery receipt; it remains saved in the sending state and will not be sent again automatically.`);
      continue;
    }

    const completeUrl = new URL('review/complete', previewUrl);
    try {
      const { response: completeResponse, data: complete } = await postJson(fetchImpl, completeUrl, {
        reviewer,
        submissionId: claim.submission.id,
        messageId: receipt,
      });
      if (!completeResponse.ok || complete.sent !== true) {
        throw new Error(complete.error || `The preview answered ${completeResponse.status}.`);
      }
      sent++;
    } catch (error) {
      report(`Submission ${claim.submission.id} was admitted as message ${receipt}, but its delivery receipt could not be saved: ${error?.message || error}. It will not be sent again automatically.`);
    }
  }
  return { queued: queue.submissions.length, sent };
}
