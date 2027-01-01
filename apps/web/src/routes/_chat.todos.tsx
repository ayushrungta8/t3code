import { createFileRoute } from "@tanstack/react-router";

import { TodosPage } from "../components/todos/TodosPage";

export const Route = createFileRoute("/_chat/todos")({
  component: TodosPage,
});
