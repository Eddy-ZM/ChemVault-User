import { getAdminAccess } from "../../../../_shared/adminAccess";
import { patchAdminAccess } from "../../../../_shared/adminAccessPatch";

export const onRequestGet = getAdminAccess("pages");
export const onRequestPatch = patchAdminAccess("pages");
