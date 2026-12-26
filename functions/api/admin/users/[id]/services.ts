import { getAdminAccess } from "../../../../_shared/adminAccess";
import { patchAdminAccess } from "../../../../_shared/adminAccessPatch";

export const onRequestGet = getAdminAccess("services");
export const onRequestPatch = patchAdminAccess("services");
