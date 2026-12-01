export const deletedForUser = (user) => `user:${user.id}`;

export function isMessageAuthor(message, user) {
  return message.author_id != null
    ? message.author_id === user.id
    : message.author === user.full_name;
}

export function isMessageHidden(message, user) {
  return message.deleted_for?.some((entry) => entry === deletedForUser(user) || entry === user.full_name);
}
