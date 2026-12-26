import type { ProjectDesignSource } from "@/services/design-plugins/project-designs.service";

type Owner = Pick<ProjectDesignSource, "type" | "uuid">;

/** The `id` of a proposal's or document's group of designs under the "Design" filter. */
export const designGroupId = ({ type, uuid }: Owner) => `designs-${type}-${uuid}`;

/** The address of that group: the "Design" filter, scrolled to the group. */
export const designGroupHref = (projectUuid: string, owner: Owner) => `/projects/${projectUuid}/documents?type=design#${designGroupId(owner)}`;
