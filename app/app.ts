/**
 * Component: the functions app.contract calls by name (Exact 3)
 * Documentation: documentation/frontend/exact3-data.md
 *
 * Each opens the kept settings, runs its function in data/sources.ts and saves what that changed.
 */
import { openStore } from './data/platform';
import type { Store } from './data/platform';
import {
  loadSessionSource,
  signInSource,
  registerSource,
  loadAuthOptionsSource,
  checkServerSource,
  loadServerSource,
  saveServerSource,
  signOutSource,
  loadNotesSource,
  loadWaitingSource,
  sendWaitingSource,
  settleWaitingSource,
  createNoteDraftSource,
  updateNoteSource,
  patchNoteSource,
  trashNoteSource,
  restoreNoteSource,
  deleteNoteSource,
  loadNoteLinksSource,
  createShareLinkSource,
  revokeLinkSource,
  loadNoteSharesSource,
  shareNoteSource,
  unshareNoteSource,
  loadSharedSource,
  loadPublicNoteSource,
  uploadNoteImagesSource,
  importNotesSource,
  exportNotesSource,
  loadListsSource,
  readNoteSource,
  openDailySource,
  renameNoteLinksSource,
  loadVersionsSource,
  loadVersionSource,
  restoreVersionSource,
  clearVersionsSource,
  findTaskSource,
  makeNoteTaskSource,
  createListSource,
  loadTemplatesSource,
  searchAllSource,
  makeNoteFolderSource,
  deleteNoteFolderSource,
  saveNoteTemplateSource,
  saveListTemplateSource,
  deleteTemplateSource,
  makeListFromTemplateSource,
  renameUncategorizedSource,
  loadTasksSource,
  createTaskSource,
  createTaskFullSource,
  updateTaskSource,
  setTaskDoneInSource,
  setTaskDoneSource,
  patchTaskSource,
  moveTaskSource,
  deleteTaskSource,
  reorderTasksSource,
  loadSubtasksSource,
  loadMembersSource,
  assignTaskSource,
  addBlockerSource,
  removeBlockerSource,
  loadNotificationsSource,
  markNotificationsReadSource,
  loadBoardSubtasksSource,
  createSubtaskSource,
  loadSectionsSource,
  createSectionSource,
  renameSectionSource,
  updateSectionSource,
  lucideIconsSource,
  lucideSearchSource,
  loadTaskFoldersSource,
  createFolderSource,
  updateListSource,
  deleteListSource,
  loadListSharesSource,
  shareListWithSource,
  unshareListSource,
  loadSharedListsSource,
  loadTaskHomeSource,
  loadTaskNotesSource,
  addTaskNoteSource,
  removeTaskNoteSource,
  tickNoteSource,
  softenBackdropSource,
  showUnreadSource,
  loadTaskHistorySource,
  loadAttachmentsSource,
  uploadTaskImagesSource,
  loadProfileSource,
  updateNameSource,
  updateStyleSource,
  uploadAvatarSource,
  removeAvatarSource,
  changePasswordSource,
  loadPrefsSource,
  saveBackgroundSource,
  saveAppearanceSource,
  setListViewSource,
  loadCalendarViewSource,
  liveTicketSource,
  loadRecentTasksSource,
  loadDueSource,
  loadTaskFiltersSource,
  loadFilterTasksSource,
  saveTaskFilterSource,
  deleteTaskFilterSource,
  changeTasksSource,
  loadArchivedSource,
  archiveTaskSource,
  archiveListSource,
  archiveDoneSource,
  loadRecentEventsSource,
  loadCalendarsSource,
  subscribeCalendarSource,
  discoverCaldavSource,
  connectCaldavSource,
  syncCalendarSource,
  createCalendarSource,
  updateCalendarSource,
  deleteCalendarSource,
  createEventSource,
  updateEventSource,
  deleteEventSource,
  placeTaskSource,
  sortTasksSource,
  placeSectionSource,
  loadForgejoSource,
  loadForgejoLinkSource,
  loadAccountReposSource,
  loadAgentsSource,
  createAgentSource,
  newAgentKeySource,
  saveAgentBoardsSource,
  removeAgentSource,
  loadForgejoReposSource,
  loadForgejoRepoSource,
  loadForgejoPeopleSource,
  loadRepoTagsSource,
  connectForgejoSource,
  disconnectForgejoSource,
  linkForgejoSource,
  labelColumnsSource,
  saveForgejoPeopleSource,
  watchForgejoSource,
  syncForgejoSource,
  unlinkForgejoSource,
} from './data/sources';
import type { Result } from './data/types';

export const grants = `clock`;

async function run<A extends unknown[], R>(source: (args: A, store: Store) => R | Promise<R>, args: A): Promise<R> {
  const store = await openStore();
  try {
    return await source(args, store);
  } finally {
    await store.finish(); // a rejected login is forgotten even when the read fails
  }
}

export function loadSession(): Promise<Result<'loadSession'>> {
  return run(loadSessionSource, []);
}
export function signIn(email: string, password: string): Promise<Result<'signIn'>> {
  return run(signInSource, [email, password]);
}
export function register(email: string, password: string, name: string): Promise<Result<'register'>> {
  return run(registerSource, [email, password, name]);
}
export function loadAuthOptions(): Promise<Result<'loadAuthOptions'>> {
  return run(loadAuthOptionsSource, []);
}
export function checkServer(a0: string, a1: string): Promise<Result<'checkServer'>> {
  return run(checkServerSource, [a0, a1]);
}
export function loadServer(): Promise<Result<'loadServer'>> {
  return run(loadServerSource, []);
}
export function saveServer(url: string): Promise<Result<'saveServer'>> {
  return run(saveServerSource, [url]);
}
export function signOut(): Promise<Result<'signOut'>> {
  return run(signOutSource, []);
}
export function loadNotes(): Promise<Result<'loadNotes'>> {
  return run(loadNotesSource, []);
}
export function createNoteDraft(title: string, body: string, folder: string, tags: string[], isPinned: boolean): Promise<Result<'createNoteDraft'>> {
  return run(createNoteDraftSource, [title, body, folder, tags, isPinned]);
}
export function updateNote(id: string, title: string, body: string, isPinned: boolean, tags: string[], folder: string, base: string, alone: boolean): Promise<Result<'updateNote'>> {
  return run(updateNoteSource, [id, title, body, isPinned, tags, folder, base, alone]);
}
export function patchNote(id: string, isPinned: boolean, tags: string[], folder: string): Promise<Result<'patchNote'>> {
  return run(patchNoteSource, [id, isPinned, tags, folder]);
}
export function trashNote(id: string): Promise<Result<'trashNote'>> {
  return run(trashNoteSource, [id]);
}
export function restoreNote(id: string): Promise<Result<'restoreNote'>> {
  return run(restoreNoteSource, [id]);
}
export function deleteNote(id: string): Promise<Result<'deleteNote'>> {
  return run(deleteNoteSource, [id]);
}
export function loadNoteLinks(noteId: string): Promise<Result<'loadNoteLinks'>> {
  return run(loadNoteLinksSource, [noteId]);
}
export function createShareLink(noteId: string): Promise<Result<'createShareLink'>> {
  return run(createShareLinkSource, [noteId]);
}
export function revokeLink(linkId: string): Promise<Result<'revokeLink'>> {
  return run(revokeLinkSource, [linkId]);
}
export function loadNoteShares(noteId: string): Promise<Result<'loadNoteShares'>> {
  return run(loadNoteSharesSource, [noteId]);
}
export function shareNote(noteId: string, email: string, permission: string): Promise<Result<'shareNote'>> {
  return run(shareNoteSource, [noteId, email, permission]);
}
export function unshareNote(shareId: string): Promise<Result<'unshareNote'>> {
  return run(unshareNoteSource, [shareId]);
}
export function loadShared(): Promise<Result<'loadShared'>> {
  return run(loadSharedSource, []);
}
export function loadPublicNote(slug: string): Promise<Result<'loadPublicNote'>> {
  return run(loadPublicNoteSource, [slug]);
}
export function uploadNoteImages(noteId: string, files: string): Promise<Result<'uploadNoteImages'>> {
  return run(uploadNoteImagesSource, [noteId, files]);
}
export function importNotes(a0: string): Promise<Result<'importNotes'>> {
  return run(importNotesSource, [a0]);
}
export function exportNotes(kind: string, id: string, folder: string, name: string, vaults: boolean): Promise<Result<'exportNotes'>> {
  return run(exportNotesSource, [kind, id, folder, name, vaults]);
}
export function loadLists(): Promise<Result<'loadLists'>> {
  return run(loadListsSource, []);
}
export function readNote(id: string, body: string): Promise<Result<'readNote'>> {
  return run(readNoteSource, [id, body]);
}
export function openDaily(day: string, title: string, folder: string): Promise<Result<'openDaily'>> {
  return run(openDailySource, [day, title, folder]);
}
export function renameNoteLinks(id: string, from: string, to: string): Promise<Result<'renameNoteLinks'>> {
  return run(renameNoteLinksSource, [id, from, to]);
}
export function loadVersions(noteId: string): Promise<Result<'loadVersions'>> {
  return run(loadVersionsSource, [noteId]);
}
export function loadVersion(noteId: string, id: string): Promise<Result<'loadVersion'>> {
  return run(loadVersionSource, [noteId, id]);
}
export function restoreVersion(noteId: string, id: string): Promise<Result<'restoreVersion'>> {
  return run(restoreVersionSource, [noteId, id]);
}
export function clearVersions(noteId: string): Promise<Result<'clearVersions'>> {
  return run(clearVersionsSource, [noteId]);
}
export function findTask(id: string): Promise<Result<'findTask'>> {
  return run(findTaskSource, [id]);
}
export function makeNoteTask(listId: string, title: string, noteId: string): Promise<Result<'makeNoteTask'>> {
  return run(makeNoteTaskSource, [listId, title, noteId]);
}
export function createList(name: string, folderId: string, icon: string, color: string, grocery: boolean): Promise<Result<'createList'>> {
  return run(createListSource, [name, folderId, icon, color, grocery]);
}
export function loadTemplates(): Promise<Result<'loadTemplates'>> {
  return run(loadTemplatesSource, []);
}
export function searchAll(q: string): Promise<Result<'searchAll'>> {
  return run(searchAllSource, [q]);
}
export function makeNoteFolder(name: string, parent: string): Promise<Result<'makeNoteFolder'>> {
  return run(makeNoteFolderSource, [name, parent]);
}
export function deleteNoteFolder(path: string): Promise<Result<'deleteNoteFolder'>> {
  return run(deleteNoteFolderSource, [path]);
}
export function saveNoteTemplate(name: string, title: string, body: string): Promise<Result<'saveNoteTemplate'>> {
  return run(saveNoteTemplateSource, [name, title, body]);
}
export function saveListTemplate(listId: string, name: string): Promise<Result<'saveListTemplate'>> {
  return run(saveListTemplateSource, [listId, name]);
}
export function deleteTemplate(id: string): Promise<Result<'deleteTemplate'>> {
  return run(deleteTemplateSource, [id]);
}
export function makeListFromTemplate(name: string, json: string): Promise<Result<'makeListFromTemplate'>> {
  return run(makeListFromTemplateSource, [name, json]);
}
export function renameUncategorized(id: string, name: string): Promise<Result<'renameUncategorized'>> {
  return run(renameUncategorizedSource, [id, name]);
}
export function loadTasks(listId: string): Promise<Result<'loadTasks'>> {
  return run(loadTasksSource, [listId]);
}
export function createTask(listId: string, sectionId: string, title: string): Promise<Result<'createTask'>> {
  return run(createTaskSource, [listId, sectionId, title]);
}
export function createTaskFull(listId: string, sectionId: string, title: string, notes: string, url: string, startDay: string, dueDay: string, dueTime: string, reminder: string, recurrence: string, flagged: boolean, priority: number, tags: string[]): Promise<Result<'createTaskFull'>> {
  return run(createTaskFullSource, [listId, sectionId, title, notes, url, startDay, dueDay, dueTime, reminder, recurrence, flagged, priority, tags]);
}
export function updateTask(id: string, title: string, notes: string, url: string, startDay: string, dueDay: string, dueTime: string, reminder: string, recurrence: string, flagged: boolean, priority: number, tags: string[], listId: string, sectionId: string): Promise<Result<'updateTask'>> {
  return run(updateTaskSource, [id, title, notes, url, startDay, dueDay, dueTime, reminder, recurrence, flagged, priority, tags, listId, sectionId]);
}
export function setTaskDoneIn(id: string, done: boolean, doneSection: string): Promise<Result<'setTaskDoneIn'>> {
  return run(setTaskDoneInSource, [id, done, doneSection]);
}
export function setTaskDone(id: string, done: boolean): Promise<Result<'setTaskDone'>> {
  return run(setTaskDoneSource, [id, done]);
}
export function patchTask(id: string, flagged: boolean, priority: number): Promise<Result<'patchTask'>> {
  return run(patchTaskSource, [id, flagged, priority]);
}
export function moveTask(id: string, listId: string, sectionId: string): Promise<Result<'moveTask'>> {
  return run(moveTaskSource, [id, listId, sectionId]);
}
export function deleteTask(id: string): Promise<Result<'deleteTask'>> {
  return run(deleteTaskSource, [id]);
}
export function reorderTasks(listId: string, dragged: string, before: string): Promise<Result<'reorderTasks'>> {
  return run(reorderTasksSource, [listId, dragged, before]);
}
export function loadSubtasks(parentId: string): Promise<Result<'loadSubtasks'>> {
  return run(loadSubtasksSource, [parentId]);
}
export function loadMembers(listId: string): Promise<Result<'loadMembers'>> {
  return run(loadMembersSource, [listId]);
}
export function assignTask(id: string, people: string): Promise<Result<'assignTask'>> {
  return run(assignTaskSource, [id, people]);
}
export function addBlocker(id: string, taskId: string): Promise<Result<'addBlocker'>> {
  return run(addBlockerSource, [id, taskId]);
}
export function removeBlocker(id: string, repo: string, number: number): Promise<Result<'removeBlocker'>> {
  return run(removeBlockerSource, [id, repo, number]);
}
export function loadNotifications(): Promise<Result<'loadNotifications'>> {
  return run(loadNotificationsSource, []);
}
export function markNotificationsRead(): Promise<Result<'markNotificationsRead'>> {
  return run(markNotificationsReadSource, []);
}
export function loadBoardSubtasks(listId: string): Promise<Result<'loadBoardSubtasks'>> {
  return run(loadBoardSubtasksSource, [listId]);
}
export function createSubtask(listId: string, parentId: string, title: string): Promise<Result<'createSubtask'>> {
  return run(createSubtaskSource, [listId, parentId, title]);
}
export function loadSections(listId: string): Promise<Result<'loadSections'>> {
  return run(loadSectionsSource, [listId]);
}
export function createSection(listId: string, name: string, icon: string, color: string): Promise<Result<'createSection'>> {
  return run(createSectionSource, [listId, name, icon, color]);
}
export function renameSection(a0: string, sectionId: string, name: string): Promise<Result<'renameSection'>> {
  return run(renameSectionSource, [a0, sectionId, name]);
}
export function updateSection(a0: string, sectionId: string, icon: string, color: string): Promise<Result<'updateSection'>> {
  return run(updateSectionSource, [a0, sectionId, icon, color]);
}
export function lucideIcons(names: string): Promise<Result<'lucideIcons'>> {
  return run(lucideIconsSource, [names]);
}
export function lucideSearch(q: string): Promise<Result<'lucideSearch'>> {
  return run(lucideSearchSource, [q]);
}
export function loadTaskFolders(): Promise<Result<'loadTaskFolders'>> {
  return run(loadTaskFoldersSource, []);
}
export function createFolder(name: string): Promise<Result<'createFolder'>> {
  return run(createFolderSource, [name]);
}
export function updateList(id: string, name: string, folderId: string, icon: string, color: string, grocery: boolean): Promise<Result<'updateList'>> {
  return run(updateListSource, [id, name, folderId, icon, color, grocery]);
}
export function deleteList(id: string): Promise<Result<'deleteList'>> {
  return run(deleteListSource, [id]);
}
export function loadListShares(listId: string): Promise<Result<'loadListShares'>> {
  return run(loadListSharesSource, [listId]);
}
export function shareListWith(listId: string, email: string, permission: string): Promise<Result<'shareListWith'>> {
  return run(shareListWithSource, [listId, email, permission]);
}
export function unshareList(shareId: string): Promise<Result<'unshareList'>> {
  return run(unshareListSource, [shareId]);
}
export function loadSharedLists(): Promise<Result<'loadSharedLists'>> {
  return run(loadSharedListsSource, []);
}
export function loadTaskHome(taskId: string): Promise<string> {
  return run(loadTaskHomeSource, [taskId]);
}
export function loadTaskNotes(taskId: string): Promise<Result<'loadTaskNotes'>> {
  return run(loadTaskNotesSource, [taskId]);
}
export function addTaskNote(taskId: string, body: string): Promise<Result<'addTaskNote'>> {
  return run(addTaskNoteSource, [taskId, body]);
}
export function loadTaskHistory(taskId: string): Promise<Result<'loadTaskHistory'>> {
  return run(loadTaskHistorySource, [taskId]);
}
export function showUnread(count: number): Promise<Result<'showUnread'>> {
  return run(showUnreadSource, [count]);
}
export function softenBackdrop(): Promise<Result<'softenBackdrop'>> {
  return run(softenBackdropSource, []);
}
export function tickNote(taskId: string, noteId: string, index: number, line: string, checked: boolean): Promise<Result<'tickNote'>> {
  return run(tickNoteSource, [taskId, noteId, index, line, checked]);
}
export function removeTaskNote(taskId: string, noteId: string): Promise<Result<'removeTaskNote'>> {
  return run(removeTaskNoteSource, [taskId, noteId]);
}
export function loadAttachments(taskId: string): Promise<Result<'loadAttachments'>> {
  return run(loadAttachmentsSource, [taskId]);
}
export function uploadTaskImages(taskId: string, files: string): Promise<Result<'uploadTaskImages'>> {
  return run(uploadTaskImagesSource, [taskId, files]);
}
export function loadProfile(): Promise<Result<'loadProfile'>> {
  return run(loadProfileSource, []);
}
export function updateName(name: string): Promise<Result<'updateName'>> {
  return run(updateNameSource, [name]);
}
export function updateStyle(icon: string, color: string): Promise<Result<'updateStyle'>> {
  return run(updateStyleSource, [icon, color]);
}
export function uploadAvatar(): Promise<Result<'uploadAvatar'>> {
  return run(uploadAvatarSource, []);
}
export function removeAvatar(): Promise<Result<'removeAvatar'>> {
  return run(removeAvatarSource, []);
}
export function changePassword(current: string, next: string): Promise<Result<'changePassword'>> {
  return run(changePasswordSource, [current, next]);
}
// Changes that wait for the server (documentation/frontend/offline.md).
export function loadWaiting(): Promise<Result<'loadWaiting'>> {
  return run(loadWaitingSource, []);
}
export function sendWaiting(): Promise<Result<'sendWaiting'>> {
  return run(sendWaitingSource, []);
}
export function settleWaiting(what: string, key: string): Promise<Result<'settleWaiting'>> {
  return run(settleWaitingSource, [what, key]);
}
export function loadPrefs(): Promise<Result<'loadPrefs'>> {
  return run(loadPrefsSource, []);
}
export function saveBackground(scheme: string, value: string): Promise<Result<'saveBackground'>> {
  return run(saveBackgroundSource, [scheme, value]);
}
export function saveAppearance(value: string): Promise<Result<'saveAppearance'>> {
  return run(saveAppearanceSource, [value]);
}
export function setListView(id: string, mode: string): Promise<Result<'setListView'>> {
  return run(setListViewSource, [id, mode]);
}
export function loadCalendarView(today: string, anchor: string, mode: string, offset: number): Promise<Result<'loadCalendarView'>> {
  return run(loadCalendarViewSource, [today, anchor, mode, offset]);
}
export function liveTicket(attempt: number): Promise<Result<'liveTicket'>> {
  return run(liveTicketSource, [attempt]);
}
export function loadDue(today: string): Promise<Result<'loadDue'>> {
  return run(loadDueSource, [today]);
}
export function loadTaskFilters(): Promise<Result<'loadTaskFilters'>> {
  return run(loadTaskFiltersSource, []);
}
export function loadFilterTasks(id: string, text: string, tag: string, listId: string, priority: number, flagged: boolean, assigned: string, due: string, today: string): Promise<Result<'loadFilterTasks'>> {
  return run(loadFilterTasksSource, [id, text, tag, listId, priority, flagged, assigned, due, today]);
}
export function saveTaskFilter(id: string, name: string, text: string, tag: string, listId: string, priority: number, flagged: boolean, assigned: string, due: string): Promise<Result<'saveTaskFilter'>> {
  return run(saveTaskFilterSource, [id, name, text, tag, listId, priority, flagged, assigned, due]);
}
export function deleteTaskFilter(id: string): Promise<Result<'deleteTaskFilter'>> {
  return run(deleteTaskFilterSource, [id]);
}
export function changeTasks(ids: string[], asked: string[]): Promise<Result<'changeTasks'>> {
  return run(changeTasksSource, [ids, asked]);
}
export function loadArchived(open: boolean): Promise<Result<'loadArchived'>> {
  return run(loadArchivedSource, [open]);
}
export function archiveTask(id: string, archived: boolean): Promise<Result<'archiveTask'>> {
  return run(archiveTaskSource, [id, archived]);
}
export function archiveList(id: string, archived: boolean): Promise<Result<'archiveList'>> {
  return run(archiveListSource, [id, archived]);
}
export function archiveDone(id: string): Promise<Result<'archiveDone'>> {
  return run(archiveDoneSource, [id]);
}
export function loadRecentTasks(): Promise<Result<'loadRecentTasks'>> {
  return run(loadRecentTasksSource, []);
}
export function loadRecentEvents(today: string, hidden: string[]): Promise<Result<'loadRecentEvents'>> {
  return run(loadRecentEventsSource, [today, hidden]);
}
export function loadCalendars(): Promise<Result<'loadCalendars'>> {
  return run(loadCalendarsSource, []);
}
export function subscribeCalendar(url: string, name: string, username: string, password: string): Promise<Result<'subscribeCalendar'>> {
  return run(subscribeCalendarSource, [url, name, username, password]);
}
export function discoverCaldav(url: string, username: string, password: string): Promise<Result<'discoverCaldav'>> {
  return run(discoverCaldavSource, [url, username, password]);
}
export function connectCaldav(url: string, username: string, password: string, picked: string): Promise<Result<'connectCaldav'>> {
  return run(connectCaldavSource, [url, username, password, picked]);
}
export function syncCalendar(id: string): Promise<Result<'syncCalendar'>> {
  return run(syncCalendarSource, [id]);
}
export function createCalendar(name: string): Promise<Result<'createCalendar'>> {
  return run(createCalendarSource, [name]);
}
export function updateCalendar(id: string, name: string, color: string, isActive: boolean): Promise<Result<'updateCalendar'>> {
  return run(updateCalendarSource, [id, name, color, isActive]);
}
export function deleteCalendar(id: string): Promise<Result<'deleteCalendar'>> {
  return run(deleteCalendarSource, [id]);
}
export function createEvent(calendarId: string, title: string, notes: string, url: string, location: string, allDay: boolean, startDay: string, startTime: string, endDay: string, endTime: string, repeat: string, alert: string, attendees: string[]): Promise<Result<'createEvent'>> {
  return run(createEventSource, [calendarId, title, notes, url, location, allDay, startDay, startTime, endDay, endTime, repeat, alert, attendees]);
}
export function updateEvent(eventId: string, title: string, notes: string, url: string, location: string, allDay: boolean, startDay: string, startTime: string, endDay: string, endTime: string, repeat: string, alert: string, attendees: string[]): Promise<Result<'updateEvent'>> {
  return run(updateEventSource, [eventId, title, notes, url, location, allDay, startDay, startTime, endDay, endTime, repeat, alert, attendees]);
}
export function deleteEvent(eventId: string): Promise<Result<'deleteEvent'>> {
  return run(deleteEventSource, [eventId]);
}
export function placeTask(listId: string, taskId: string, sectionId: string, before: string, doneFlag: string): Promise<Result<'placeTask'>> {
  return run(placeTaskSource, [listId, taskId, sectionId, before, doneFlag]);
}
export function sortTasks(listId: string, spec: string): Promise<Result<'sortTasks'>> {
  return run(sortTasksSource, [listId, spec]);
}
export function placeSection(listId: string, id: string, before: string): Promise<Result<'placeSection'>> {
  return run(placeSectionSource, [listId, id, before]);
}
// AI agents (documentation/backend/services/agents.md).
export function loadAgents(): Promise<Result<'loadAgents'>> {
  return run(loadAgentsSource, []);
}
export function createAgent(name: string, app: string, listIds: string[]): Promise<Result<'createAgent'>> {
  return run(createAgentSource, [name, app, listIds]);
}
export function newAgentKey(id: string): Promise<Result<'newAgentKey'>> {
  return run(newAgentKeySource, [id]);
}
export function saveAgentBoards(id: string, listIds: string[]): Promise<Result<'saveAgentBoards'>> {
  return run(saveAgentBoardsSource, [id, listIds]);
}
export function removeAgent(id: string): Promise<Result<'removeAgent'>> {
  return run(removeAgentSource, [id]);
}
// Boards linked to a Forgejo repo (documentation/backend/services/forgejo.md).
export function loadForgejo(): Promise<Result<'loadForgejo'>> {
  return run(loadForgejoSource, []);
}
export function loadForgejoLink(listId: string): Promise<Result<'loadForgejoLink'>> {
  return run(loadForgejoLinkSource, [listId]);
}
export function loadAccountRepos(ids: string): Promise<Result<'loadAccountRepos'>> {
  return run(loadAccountReposSource, [ids]);
}
export function loadForgejoRepos(accountId: string): Promise<Result<'loadForgejoRepos'>> {
  return run(loadForgejoReposSource, [accountId]);
}
export function loadForgejoRepo(accountId: string, name: string): Promise<Result<'loadForgejoRepo'>> {
  return run(loadForgejoRepoSource, [accountId, name]);
}
export function loadForgejoPeople(listId: string): Promise<Result<'loadForgejoPeople'>> {
  return run(loadForgejoPeopleSource, [listId]);
}
export function loadRepoTags(listId: string): Promise<Result<'loadRepoTags'>> {
  return run(loadRepoTagsSource, [listId]);
}
export function connectForgejo(provider: string, address: string, token: string): Promise<Result<'connectForgejo'>> {
  return run(connectForgejoSource, [provider, address, token]);
}
export function disconnectForgejo(accountId: string): Promise<Result<'disconnectForgejo'>> {
  return run(disconnectForgejoSource, [accountId]);
}
export function linkForgejo(listId: string, accountId: string, name: string, labelIds: string[], columns: string[], people: string[], bots: string[]): Promise<Result<'linkForgejo'>> {
  return run(linkForgejoSource, [listId, accountId, name, labelIds, columns, people, bots]);
}
export function labelColumns(listId: string, kind: string, values: string[]): Promise<Result<'labelColumns'>> {
  return run(labelColumnsSource, [listId, kind, values]);
}
export function saveForgejoPeople(listId: string, people: string[], bots: string[]): Promise<Result<'saveForgejoPeople'>> {
  return run(saveForgejoPeopleSource, [listId, people, bots]);
}
export function watchForgejo(listId: string): Promise<Result<'watchForgejo'>> {
  return run(watchForgejoSource, [listId]);
}
export function syncForgejo(listId: string): Promise<Result<'syncForgejo'>> {
  return run(syncForgejoSource, [listId]);
}
export function unlinkForgejo(listId: string): Promise<Result<'unlinkForgejo'>> {
  return run(unlinkForgejoSource, [listId]);
}
