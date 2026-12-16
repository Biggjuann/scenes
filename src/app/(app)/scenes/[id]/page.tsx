import { SceneEditor } from "./SceneEditor";

export default async function ScenePage({ params }: { params: Promise<{ id: string }> }) {
  const { id } = await params;
  return <SceneEditor id={id} />;
}
