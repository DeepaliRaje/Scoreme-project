import { Router, type IRouter } from "express";
import healthRouter from "./health.js";
import workflowsRouter from "./workflows.js";
import requestsRouter from "./requests.js";
import auditRouter from "./audit.js";

const router: IRouter = Router();

router.use(healthRouter);
router.use("/workflows", workflowsRouter);
router.use("/requests", requestsRouter);
router.use("/audit", auditRouter);

export default router;
