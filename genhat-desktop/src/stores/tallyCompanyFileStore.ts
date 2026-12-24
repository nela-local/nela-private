import { create } from "zustand";
import {
  addPin,
  companyKey,
  emptyCompanyFile,
  fileFor,
  loadCompanyFiles,
  putFile,
  removeNote,
  removePin,
  saveCompanyFiles,
  upsertNote,
  type CompanyFile,
  type CompanyLanguage,
  type PartyNote,
} from "../app/tallyCompanyFile";

type TallyCompanyFileState = {
  files: Record<string, CompanyFile>;
  pendingQuestion: string | null;
  replace: (company: string, file: CompanyFile) => void;
  patch: (company: string, partial: Partial<CompanyFile>) => void;
  remember: (company: string, note: Omit<PartyNote, "updatedAt">) => void;
  forget: (company: string, party: string) => void;
  pin: (company: string, question: string) => void;
  unpin: (company: string, question: string) => void;
  setLanguage: (company: string, language: CompanyLanguage) => void;
  askPin: (question: string) => void;
  clearPendingQuestion: () => void;
};

function write(files: Record<string, CompanyFile>) {
  saveCompanyFiles(files);
  return files;
}

export const useTallyCompanyFileStore = create<TallyCompanyFileState>((set, get) => ({
  files: loadCompanyFiles(),
  pendingQuestion: null,
  replace: (company, file) => {
    const named = { ...file, company: company.trim() || file.company };
    set({ files: write(putFile(get().files, named)) });
  },
  patch: (company, partial) => {
    const current = fileFor(get().files, company);
    const next = { ...current, ...partial, company: company.trim() || current.company };
    set({ files: write(putFile(get().files, next)) });
  },
  remember: (company, note) => {
    const current = fileFor(get().files, company);
    const next = upsertNote(
      { ...current, company: company.trim() || current.company },
      { ...note, updatedAt: new Date().toISOString() },
    );
    set({ files: write(putFile(get().files, next)) });
  },
  forget: (company, party) => {
    const current = fileFor(get().files, company);
    set({
      files: write(
        putFile(get().files, removeNote({ ...current, company: company.trim() }, party)),
      ),
    });
  },
  pin: (company, question) => {
    const current = fileFor(get().files, company);
    set({
      files: write(
        putFile(get().files, addPin({ ...current, company: company.trim() }, question)),
      ),
    });
  },
  unpin: (company, question) => {
    const current = fileFor(get().files, company);
    set({
      files: write(
        putFile(get().files, removePin({ ...current, company: company.trim() }, question)),
      ),
    });
  },
  setLanguage: (company, language) => {
    const current = fileFor(get().files, company);
    set({
      files: write(
        putFile(get().files, { ...current, company: company.trim(), language }),
      ),
    });
  },
  askPin: (question) => set({ pendingQuestion: question }),
  clearPendingQuestion: () => set({ pendingQuestion: null }),
}));

export function activeCompanyFile(company: string): CompanyFile {
  const key = companyKey(company);
  if (!key) return emptyCompanyFile("");
  return fileFor(useTallyCompanyFileStore.getState().files, company);
}
