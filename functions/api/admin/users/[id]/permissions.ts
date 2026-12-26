import { getAdminAccess } from "../../../../_shared/adminAccess";
import { patchAdminAccess } from "../../../../_shared/adminAccessPatch";

export const onRequestGet = getAdminAccess("permissions");
export const onRequestPatch = patchAdminAccess("permissions");
