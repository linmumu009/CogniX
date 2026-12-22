'use strict';

// Native inputs own their images until delivery or recovery. A delivered
// steering message keeps its images in the task record for that answer.
function attachmentOwners(message) {
  const steps = Array.isArray(message?.timeline) ? message.timeline : [];
  return [message,message?.queuedSteer,message?.queuedFollowup,...(Array.isArray(message?.queuedTail) ? message.queuedTail : []),...steps]
    .filter(item => Array.isArray(item?.attachments));
}

function chatAttachments(chat) {
  const draft = Array.isArray(chat?.draftFiles) ? chat.draftFiles : [];
  const messages = Array.isArray(chat?.messages) ? chat.messages : [];
  return [...draft,...messages.flatMap(message =>
    attachmentOwners(message).flatMap(item => item.attachments))];
}

module.exports = {attachmentOwners,chatAttachments};
