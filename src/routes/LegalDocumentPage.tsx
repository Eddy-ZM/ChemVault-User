import { Link } from "react-router-dom";
import { ArrowLeft } from "lucide-react";
import { AgreementContent, type AgreementKind } from "../components/LegalAgreement";
import { PublicPage } from "../components/Suite";

export function LegalDocumentPage({ kind }: { kind: AgreementKind }) {
  return (
    <PublicPage className="legal-page">
      <Link className="back-link" to="/">
        <ArrowLeft size={16} /> User Center
      </Link>
      <AgreementContent kind={kind} />
    </PublicPage>
  );
}
