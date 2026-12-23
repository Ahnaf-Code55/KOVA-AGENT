export type PeopleRevisions = {
  contacts: number;
  messages: number;
};

export const initialPeopleRevisions: PeopleRevisions = { contacts: 0, messages: 0 };

/**
 * Refreshing contacts is allowed to change the selected contact (the list is
 * re-fetched and selection falls back to the first valid contact).
 */
export function bumpContactsRevision(current: PeopleRevisions): PeopleRevisions {
  return { ...current, contacts: current.contacts + 1 };
}

/**
 * Retrying a failed message thread must only re-run the messages effect for
 * the already selected contact; it must not touch the contact list revision.
 */
export function bumpMessagesRevision(current: PeopleRevisions): PeopleRevisions {
  return { ...current, messages: current.messages + 1 };
}
