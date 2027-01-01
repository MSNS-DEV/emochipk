import { type NextAuthOptions } from "next-auth";
import CredentialsProvider from "next-auth/providers/credentials";
import bcrypt from "bcryptjs";
import { db } from "@/server/db";

/**
 * NextAuth configuration (SRS: C-02, NFR-SEC-05)
 * Credentials Provider with bcrypt password verification.
 * JWT strategy — sessions stored in signed cookies.
 */
export const authOptions: NextAuthOptions = {
  session: { strategy: "jwt" },
  secret: process.env.NEXTAUTH_SECRET || process.env.AUTH_SECRET,
  pages: {
    signIn: "/login",
    error: "/login",
  },
  providers: [
    CredentialsProvider({
      name: "credentials",
      credentials: {
        email: { label: "Email", type: "email" },
        password: { label: "Password", type: "password" },
      },
      async authorize(credentials) {
        if (!credentials?.email || !credentials?.password) return null;

        const sanitizedEmail = credentials.email.trim().toLowerCase();
        const user = await db.user.findUnique({
          where: { email: sanitizedEmail },
        });

        if (!user || !user.isActive) return null;

        const isValid = await bcrypt.compare(credentials.password, user.password);
        if (!isValid) return null;

        return {
          id: user.id,
          email: user.email,
          name: user.name,
          role: user.role,
        };
      },
    }),
  ],
  callbacks: {
    async jwt({ token, user }) {
      if (user) {
        token.id = user.id;
        token.role = user.role;
        return token;
      }
      if (token.id) {
        const dbUser = await db.user.findUnique({
          where: { id: token.id as string },
          select: { isActive: true, passwordChangedAt: true, role: true },
        });
        const issuedAtMs = typeof token.iat === "number" ? token.iat * 1000 : 0;
        if (
          !dbUser ||
          !dbUser.isActive ||
          (dbUser.passwordChangedAt && dbUser.passwordChangedAt.getTime() > issuedAtMs)
        ) {
          return { ...token, id: undefined, role: undefined } as unknown as typeof token;
        }
        token.role = dbUser.role;
      }
      return token;
    },
    async session({ session, token }) {
      if (session.user) {
        session.user.id = token.id;
        session.user.role = token.role;
      }
      return session;
    },
  },
};
