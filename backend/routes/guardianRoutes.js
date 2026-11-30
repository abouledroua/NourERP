import { Router } from "express";
import * as guardianController from "../controllers/guardianController.js";
import { authenticateToken, requirePermission } from "../middlewares/auth.js";

const router = Router();

// Protect all routes with auth + admin check
router.use(authenticateToken);

router.get("/", requirePermission('guardians.view'), guardianController.getAllGuardians);
router.post("/", requirePermission('guardians.create'), guardianController.createGuardian);
router.put("/:id", requirePermission('guardians.edit'), guardianController.updateGuardian);
router.delete("/:id", requirePermission('guardians.delete'), guardianController.deleteGuardian);
router.post("/:id/reset-password", requirePermission('guardians.reset_password'), guardianController.resetGuardianPassword);
router.get("/:id/children", requirePermission('guardians.view'), guardianController.getGuardianChildren);

export default router;
