import React from 'react';
import { Loader2 } from 'lucide-react';
import { AssignmentPage } from './AssignmentPage';
import { BrowseCourses } from './BrowseCourses';
import { ClassPage } from './ClassPage';
import { CourseForm } from './CourseForm';
import { CoursePage } from './CoursePage';
import { GradesPage } from './GradesPage';
import { JoinCourse } from './JoinCourse';
import { LearningDashboard } from './LearningDashboard';
import { useLearningPath } from './nav';
import { QuizPage } from './QuizPage';
import { ReportPage } from './ReportPage';
import { useLearningAccess } from './useLearningAccess';

/** /learning: the dashboard when Learning is switched on for this person, otherwise a plain "not available". */
export const LearningRoute: React.FC = () => {
  const enabled = useLearningAccess();
  const { path, search } = useLearningPath();
  if (enabled === null) return <p className="py-16 text-center text-[#65676B]" aria-busy="true"><Loader2 size={22} className="mx-auto animate-spin" /></p>;
  if (!enabled) {
    return (
      <section className="ec-human mx-auto mt-6 max-w-md rounded-lg border border-[#DADDE1] bg-white p-6 text-center text-[#1A1A1A]" data-testid="learning-unavailable">
        <h1 className="text-xl font-bold">This page isn't available</h1>
        <p className="mt-2 text-sm text-[#65676B]">eChat Learning isn't open yet.</p>
      </section>
    );
  }
  if (path === '/learning/courses') return <BrowseCourses />;
  if (path === '/learning/courses/new') return <CourseForm />;
  if (path === '/learning/join') return <JoinCourse initialCode={search.get('code') || ''} />;
  const work = path.match(/^\/learning\/courses\/(crs_[a-z0-9]+)\/(assignments|quizzes)\/((?:asg|qiz)_[a-z0-9]+)$/);
  if (work) return work[2] === 'assignments' ? <AssignmentPage key={work[3]} courseId={work[1]} assignmentId={work[3]} /> : <QuizPage key={work[3]} courseId={work[1]} quizId={work[3]} />;
  const live = path.match(/^\/learning\/courses\/(crs_[a-z0-9]+)\/classes\/(cls_[a-z0-9]+)$/);
  if (live) return <ClassPage key={live[2]} courseId={live[1]} classId={live[2]} />;
  const report = path.match(/^\/learning\/courses\/(crs_[a-z0-9]+)\/report$/);
  if (report) return <ReportPage key={report[1]} courseId={report[1]} />;
  const grades = path.match(/^\/learning\/courses\/(crs_[a-z0-9]+)\/grades$/);
  if (grades) return <GradesPage key={grades[1]} courseId={grades[1]} />;
  const course = path.match(/^\/learning\/courses\/(crs_[a-z0-9]+)$/);
  if (course) return <CoursePage key={course[1]} courseId={course[1]} />;
  return <LearningDashboard />;
};

export default LearningRoute;
