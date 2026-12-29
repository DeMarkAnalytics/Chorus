const projectHref = (uuid: string) => `/projects/${uuid}`;
export const proposalHref = (projectUuid: string, uuid: string) => `${projectHref(projectUuid)}/proposals/${uuid}`;
export const taskHref = (projectUuid: string, uuid: string) => `${projectHref(projectUuid)}/tasks/${uuid}`;
export const ideaHref = (projectUuid: string, uuid: string) => `${projectHref(projectUuid)}/dashboard/${uuid}`;
export const documentHref = (projectUuid: string, uuid: string) => `${projectHref(projectUuid)}/documents/${uuid}`;

export const itemHrefs = { idea: ideaHref, proposal: proposalHref, task: taskHref, document: documentHref };
