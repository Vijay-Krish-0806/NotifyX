-- DropForeignKey
ALTER TABLE "template_versions" DROP CONSTRAINT "template_versions_organization_id_template_id_fkey";

-- AddForeignKey
ALTER TABLE "template_versions" ADD CONSTRAINT "template_versions_organization_id_template_id_fkey" FOREIGN KEY ("organization_id", "template_id") REFERENCES "templates"("organization_id", "id") ON DELETE CASCADE ON UPDATE CASCADE;
