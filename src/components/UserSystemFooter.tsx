import { Link } from "react-router-dom";

export function UserSystemFooter() {
  return (
    <footer className="user-system-footer">
      <span>© {new Date().getFullYear()} ChemVault</span>
      <nav aria-label="Information">
        <a href="https://chemvault.science/" data-cv-link="main">ChemVault</a>
        <Link to="/terms">Terms</Link>
        <Link to="/privacy">Privacy</Link>
        <a href="https://docs.chemvault.science/manual/user-center/" data-cv-link="docs" data-cv-path="/manual/user-center/">User guide</a>
      </nav>
    </footer>
  );
}
